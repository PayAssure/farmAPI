import { Controller, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Logger, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, timingSafeEqual } from 'crypto';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/prisma.service';
import { PaymentOrchestrationService } from './payment-orchestration.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private prisma: PrismaService,
    private orchestration: PaymentOrchestrationService,
  ) {}

  private verifyCallback(headers: Record<string, unknown>, req: any) {
    const expected = process.env.MPESA_CALLBACK_SIGNATURE;
    if (!expected) return;
    const provided = String(headers['x-payassure-signature'] || '');
    let accepted = false;
    if (provided === expected) {
      accepted = true;
    } else if (provided.startsWith('sha256=')) {
      const digest = createHash('sha256').update(JSON.stringify(req.body || {})).digest('hex');
      const left = Buffer.from(provided.slice(7), 'utf8');
      const right = Buffer.from(digest, 'utf8');
      accepted = left.length === right.length && timingSafeEqual(left, right);
    }
    if (!accepted) throw new ForbiddenException('Invalid callback signature');
  }

  @Post('callbacks/mpesa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive and validate the M-Pesa STK callback' })
  async callback(@Req() req: any, @Headers() headers: Record<string, unknown>) {
    try {
      this.verifyCallback(headers, req);
      await this.orchestration.processStkCallback(req.body || {});
    } catch (error) {
      this.logger.error('Failed to process M-Pesa STK callback', error instanceof Error ? error.stack : String(error));
    }
    return { ResultCode: 0, ResultDesc: 'Accepted' };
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
    const finalStatuses = ['SUCCESS', 'FAILED', 'CANCELLED', 'TIMEOUT'];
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

  @Post('callbacks/b2c-result/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout result' })
  async b2cCallback(@Param('splitId') splitId: string, @Req() req: any, @Headers() headers: Record<string, unknown>) {
    this.verifyCallback(headers, req);
    const payout = await this.prisma.payout.findUnique({
      where: { splitId },
      include: { split: true },
    });
    if (!payout) return { success: true, acknowledged: true };
    const result = req.body?.Result || req.body?.result || {};
    const resultCode = Number(result.ResultCode);
    const conversationId = String(result.ConversationID || result.OriginatorConversationID || '');
    const eventKey = `b2c-result:${splitId}:${conversationId}:${Number.isInteger(resultCode) ? resultCode : 'missing'}`;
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
        const status = Number.isInteger(resultCode) && resultCode === 0 ? 'SUCCESSFUL' : 'FAILED';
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
      throw error;
    }
    return { success: true, acknowledged: true };
  }

  @Post('callbacks/b2c-timeout/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout timeout' })
  async b2cTimeout(@Param('splitId') splitId: string, @Req() req: any, @Headers() headers: Record<string, unknown>) {
    this.verifyCallback(headers, req);
    const payout = await this.prisma.payout.findUnique({ where: { splitId } });
    if (!payout) return { success: true, acknowledged: true };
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
      throw error;
    }
    return { success: true, acknowledged: true, status: 'TIMEOUT' };
  }
}
