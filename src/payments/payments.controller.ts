import { Controller, Get, HttpCode, HttpStatus, Logger, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { serializeRedacted } from '../common/logging';
import { PrismaService } from '../common/prisma.service';
import { PaymentOrchestrationService } from './payment-orchestration.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PaymentEventDispatcherService } from './payment-event-dispatcher.service';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private prisma: PrismaService,
    private orchestration: PaymentOrchestrationService,
    private paymentEvents: PaymentEventDispatcherService,
  ) {}

  @Post('callbacks/mpesa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive and validate the M-Pesa STK callback' })
  async callback(@Req() req: any) {
    const callbackBody = req.body || {};
    this.logger.log(`M-Pesa STK callback received data=${JSON.stringify(callbackBody)}`);
    try {
      const result = await this.orchestration.processStkCallback(callbackBody);
      this.logger.log(
        `M-Pesa STK callback interpreted result=${JSON.stringify(result)} ` +
        `interpretation=${'status' in result ? result.status : ('invalid' in result ? 'INVALID_CALLBACK' : 'ACKNOWLEDGED')}`,
      );
      if ('status' in result &&
          (result.status === 'FAILED' || result.status === 'CANCELLED' || result.status === 'TIMEOUT')) {
        await this.dispatchStkFinalEvent(callbackBody, result.status as 'FAILED' | 'CANCELLED' | 'TIMEOUT');
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown callback processing error';
      this.logger.error(`Failed to process M-Pesa STK callback: ${reason}`, error instanceof Error ? error.stack : undefined);
      await this.dispatchStkFinalEvent(callbackBody, 'FAILED', reason);
    }
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  private async dispatchStkFinalEvent(callbackBody: any, status: 'FAILED' | 'CANCELLED' | 'TIMEOUT', fallbackReason?: string) {
    const checkoutRequestId = callbackBody?.Body?.stkCallback?.CheckoutRequestID;
    if (typeof checkoutRequestId !== 'string') {
      this.logger.warn(`STK final event dispatch skipped: missing CheckoutRequestID`);
      return;
    }

    const payment = await this.prisma.payment.findUnique({
      where: { checkoutRequestId },
      select: { id: true, failureReason: true, statusMessage: true },
    });
    if (!payment) {
      this.logger.warn(`STK final event dispatch skipped: unknown checkoutRequestId=${checkoutRequestId}`);
      return;
    }

    const event = await this.paymentEvents.emit({
      paymentId: payment.id,
      eventType: status === 'CANCELLED'
        ? 'payment.cancelled'
        : status === 'TIMEOUT'
          ? 'payment.timeout'
          : 'payment.failed',
      status,
      message: payment.statusMessage || (
        status === 'CANCELLED'
          ? 'Payment cancelled by the customer.'
          : status === 'TIMEOUT'
            ? 'The payment prompt timed out.'
            : 'The payment failed.'
      ),
      failureStage: 'payment',
      failureReason: payment.failureReason || fallbackReason,
    });
    this.logger.log(
      `STK final webhook event dispatch checkoutRequestId=${checkoutRequestId} paymentId=${payment.id} ` +
      `status=${status} eventStored=${Boolean(event)} failureReason=${payment.failureReason || fallbackReason || 'none'}`,
    );
  }

  @Get(':paymentId/status')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get the authenticated user payment status' })
  async status(@Param('paymentId') paymentId: string, @Req() req: any) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { job: true } });
    if (!payment) return { status: 'FAILED', message: 'Payment not found', failureReason: 'PAYMENT_NOT_FOUND', receiptNumber: null, final: true };
    const canonicalPartyId = req.user.partyId ?? req.user.sub;
    if (payment.job.driverId !== canonicalPartyId) {
      return { status: 'FAILED', message: 'Payment not found', failureReason: 'PAYMENT_NOT_FOUND', receiptNumber: null, final: true };
    }
    const finalStatuses = ['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT'];
    return {
      paymentId: payment.id,
      status: payment.status,
      message: payment.statusMessage,
      failureReason: payment.failureReason,
      resultCode: payment.resultCode,
      receiptNumber: payment.receiptNumber,
      expiresAt: payment.expiresAt,
      completedAt: payment.completedAt,
      final: finalStatuses.includes(payment.status),
    };
  }

  @Get(':paymentId/events')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Replay all webhook events emitted for an authenticated user payment' })
  async replayEvents(@Param('paymentId') paymentId: string, @Req() req: any) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { job: { select: { driverId: true } } },
    });
    const canonicalPartyId = req.user.partyId ?? req.user.sub;
    if (!payment || payment.job.driverId !== canonicalPartyId) {
      throw new NotFoundException('Payment not found');
    }
    const events = await this.paymentEvents.replay(paymentId);
    return {
      paymentId,
      events: events.map((event) => ({
        eventId: event.eventId,
        eventType: event.eventType,
        paymentId: event.paymentId,
        sequence: event.sequence,
        status: event.status,
        message: event.message,
        ...(event.failureStage ? { failureStage: event.failureStage } : {}),
        ...(event.failureReason ? { failureReason: event.failureReason } : {}),
        ...(event.receiptNumber ? { receiptNumber: event.receiptNumber } : {}),
        timestamp: event.timestamp.toISOString(),
      })),
    };
  }

  @Post('callbacks/b2c-result/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout result' })
  async b2cCallback(@Param('splitId') splitId: string, @Req() req: any) {
    this.logger.log(`M-Pesa B2C result callback received splitId=${splitId} data=${serializeRedacted(req.body || {})}`);
    const payout = await this.prisma.payout.findUnique({
      where: { splitId },
      include: { split: true },
    });
    if (!payout) {
      this.logger.warn(`M-Pesa B2C result callback has no payout splitId=${splitId}`);
      return { success: true, acknowledged: true };
    }
    if (payout.status === 'SUCCESSFUL' || payout.status === 'FAILED') {
      this.logger.log(`Duplicate B2C result ignored splitId=${splitId} payoutStatus=${payout.status}`);
      return { success: true, acknowledged: true, duplicate: true };
    }
    const result = req.body?.Result || req.body?.result || {};
    const resultCode = Number(result.ResultCode);
    const conversationId = String(result.ConversationID || result.OriginatorConversationID || '');
    const originatorId = String(result.OriginatorConversationID || '');
    const eventKey = `b2c-result:${splitId}:${conversationId}:${Number.isInteger(resultCode) ? resultCode : 'missing'}`;
    let status: 'SUCCESSFUL' | 'FAILED' | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.callbackEvent.create({
          data: {
            eventKey,
            type: 'B2C_RESULT',
            payoutId: payout.id,
            payload: req.body as Prisma.InputJsonValue,
          },
        });
        if (payout.status === 'SUCCESSFUL' || payout.status === 'FAILED') {
          return;
        }
        status = Number.isInteger(resultCode) && resultCode === 0 ? 'SUCCESSFUL' : 'FAILED';
        await tx.payout.update({
          where: { id: payout.id },
          data: {
            status,
            providerConversationId: conversationId || payout.providerConversationId || undefined,
            providerOriginatorId: String(result.OriginatorConversationID || payout.providerOriginatorId || '') || undefined,
            resultPayload: req.body,
          },
        });
        await tx.split.update({
          where: { id: splitId },
          data: {
            payoutStatus: status,
            payoutReference: conversationId || payout.providerConversationId || splitId,
            resultPayload: req.body,
          },
        });
        if (status === 'SUCCESSFUL') {
          await tx.ledgerEntry.createMany({
            data: [
              {
                paymentId: payout.split.paymentId,
                splitId,
                payoutId: payout.id,
                partyRole: payout.split.partyRole,
                entryType: 'B2C_DISBURSEMENT',
                account: 'PAYMENT_SETTLEMENT',
                direction: 'DEBIT',
                amount: payout.amount,
                sourceReference: `B2C:${conversationId || payout.providerConversationId || splitId}`,
                correlationId: payout.split.paymentId,
              },
              {
                paymentId: payout.split.paymentId,
                splitId,
                payoutId: payout.id,
                partyRole: payout.split.partyRole,
                entryType: 'B2C_DISBURSEMENT',
                account: 'RECIPIENT_PAYOUT',
                direction: 'CREDIT',
                amount: payout.amount,
                sourceReference: `B2C:${conversationId || payout.providerConversationId || splitId}`,
                correlationId: payout.split.paymentId,
              },
            ],
          });
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { success: true, acknowledged: true, duplicate: true };
      }
      const reason = error instanceof Error ? error.message : 'B2C payout callback processing failed';
      this.logger.error(`Failed to process B2C result for split ${splitId}: ${reason}`);
      await this.paymentEvents.emit({
        paymentId: payout.split.paymentId,
        eventType: 'payment.failed',
        status: 'FAILED',
        message: 'The payout callback could not be processed.',
        failureStage: 'payout',
        failureReason: reason,
      });
      return { success: false, acknowledged: true };
    }
    if (status === 'SUCCESSFUL') {
      const payment = await this.prisma.payment.findUnique({
        where: { id: payout.split.paymentId },
        include: {
          splits: {
            include: { payout: { select: { status: true } } },
          },
        },
      });
      const payoutSplits = payment?.splits.filter((split) =>
        split.amount > 0 &&
        ['TRACTOR_OWNER', 'DRIVER', 'SACCO', 'AGGREGATOR', 'PLATFORM'].includes(split.partyRole),
      ) ?? [];
      const allPayoutsSuccessful = payoutSplits.length > 0 &&
        payoutSplits.every((split) => split.payout?.status === 'SUCCESSFUL');
      if (allPayoutsSuccessful) {
        await this.paymentEvents.emit({
          paymentId: payout.split.paymentId,
          eventType: 'payment.completed',
          status: 'COMPLETED',
          message: 'Payout finished successfully.',
          receiptNumber: payment?.receiptNumber ?? undefined,
        });
      }
    } else {
      await this.paymentEvents.emit({
        paymentId: payout.split.paymentId,
        eventType: 'payment.failed',
        status: 'FAILED',
        message: 'One of the PayAssure payouts failed.',
        failureStage: 'payout',
        failureReason: `Daraja payout result code ${Number.isInteger(resultCode) ? resultCode : 'unknown'}`,
      });
    }
    this.logger.log(
      `M-Pesa B2C result callback processed splitId=${splitId} payoutId=${payout.id} ` +
      `status=${status || 'unchanged'} resultCode=${Number.isInteger(resultCode) ? resultCode : 'unknown'} ` +
      `conversationId=${conversationId || 'none'} originatorId=${originatorId || 'none'} ` +
      `result=${serializeRedacted(result)}`,
    );
    return { success: true, acknowledged: true };
  }

  @Post('callbacks/b2c-timeout/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout timeout' })
  async b2cTimeout(@Param('splitId') splitId: string, @Req() req: any) {
    this.logger.log(`M-Pesa B2C timeout callback received splitId=${splitId} data=${serializeRedacted(req.body || {})}`);
    const payout = await this.prisma.payout.findUnique({
      where: { splitId },
      include: { split: true },
    });
    if (!payout) {
      this.logger.warn(`M-Pesa B2C timeout callback has no payout splitId=${splitId}`);
      return { success: true, acknowledged: true };
    }
    if (payout.status === 'SUCCESSFUL' || payout.status === 'FAILED') {
      this.logger.log(`Duplicate B2C timeout ignored splitId=${splitId} payoutStatus=${payout.status}`);
      return { success: true, acknowledged: true, duplicate: true };
    }
    const result = req.body?.Result || req.body?.result || {};
    const conversationId = String(result.ConversationID || result.OriginatorConversationID || payout.providerConversationId || '');
    const eventKey = `b2c-timeout:${splitId}:${conversationId}:${createHash('sha256').update(JSON.stringify(req.body || {})).digest('hex')}`;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.callbackEvent.create({
          data: {
            eventKey,
            type: 'B2C_TIMEOUT',
            payoutId: payout.id,
            payload: req.body as Prisma.InputJsonValue,
          },
        });
        if (payout.status === 'SUCCESSFUL' || payout.status === 'FAILED') {
          return;
        }
        await tx.payout.update({
          where: { id: payout.id },
          data: {
            status: 'TIMEOUT',
            providerConversationId: conversationId || payout.providerConversationId || undefined,
            resultPayload: req.body,
          },
        });
        await tx.split.update({
          where: { id: splitId },
          data: {
            payoutStatus: 'TIMEOUT',
            payoutReference: conversationId || payout.providerConversationId || splitId,
            resultPayload: req.body,
          },
        });
        await tx.reconciliationDiscrepancy.create({
          data: {
            splitId,
            payoutId: payout.id,
            type: 'B2C_TIMEOUT',
            details: { requiresManualReview: true },
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { success: true, acknowledged: true, duplicate: true };
      }
      const reason = error instanceof Error ? error.message : 'B2C timeout callback processing failed';
      this.logger.error(`Failed to process B2C timeout for split ${splitId}: ${reason}`);
      await this.paymentEvents.emit({
        paymentId: payout.split.paymentId,
        eventType: 'payment.failed',
        status: 'FAILED',
        message: 'The payout timeout could not be processed.',
        failureStage: 'payout',
        failureReason: reason,
      });
      return { success: false, acknowledged: true };
    }
    await this.paymentEvents.emit({
      paymentId: payout.split.paymentId,
      eventType: 'payment.failed',
      status: 'FAILED',
      message: 'The payout timed out and requires review.',
      failureStage: 'payout',
      failureReason: 'B2C_TIMEOUT',
    });
    this.logger.log(
      `M-Pesa B2C timeout callback processed splitId=${splitId} payoutId=${payout.id} ` +
      `conversationId=${conversationId || 'none'} result=${serializeRedacted(result)}`,
    );
    return { success: true, acknowledged: true, status: 'TIMEOUT' };
  }
}
