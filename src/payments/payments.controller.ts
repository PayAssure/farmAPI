import { Controller, ForbiddenException, Headers, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private prisma: PrismaService, private mpesa: MpesaService) {}

  private verifyCallback(headers: Record<string, unknown>) {
    const expected = process.env.MPESA_CALLBACK_SIGNATURE;
    if (expected && headers['x-payassure-signature'] !== expected) throw new ForbiddenException('Invalid callback signature');
  }

  @Post('callbacks/mpesa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive and validate the M-Pesa STK callback' })
  async callback(@Req() req: any, @Headers() headers: Record<string, unknown>) {
    this.verifyCallback(headers);
    const body = req.body || {};
    const result = body.Body?.stkCallback || {};
    const metadata = result.CallbackMetadata?.Item || [];
    const amountItem = metadata.find((item: any) => item.Name === 'Amount');
    const receiptItem = metadata.find((item: any) => item.Name === 'MpesaReceiptNumber');
    const checkoutRequestId = result.CheckoutRequestID;

    const payment = await this.prisma.payment.findUnique({ where: { checkoutRequestId } });
    if (!payment) return { success: true, acknowledged: true };

    if (result.ResultCode !== 0) {
      await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED', rawCallbackPayload: body, callbackReceivedAt: new Date() } });
      await this.prisma.job.update({ where: { id: payment.jobId }, data: { status: 'FAILED' } });
      return { success: false, status: 'FAILED' };
    }

    const receivedAmount = Number(amountItem?.Value || 0);
    if (receivedAmount !== payment.amount) {
      await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED', amount: receivedAmount, mismatchReason: 'M-Pesa amount did not match job total', rawCallbackPayload: body, callbackReceivedAt: new Date() } });
      await this.prisma.job.update({ where: { id: payment.jobId }, data: { status: 'FAILED' } });
      return { success: false, status: 'FAILED', mismatch: true };
    }

    await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'SUCCESSFUL', receiptNumber: String(receiptItem?.Value || ''), rawCallbackPayload: body, callbackReceivedAt: new Date() } });

    const job = await this.prisma.job.findUnique({ where: { id: payment.jobId } });
    if (!job) return { success: true, status: 'SUCCESSFUL' };

    const rateCard = await this.prisma.rateCard.findFirst({ where: { serviceType: 'plowing', effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
    if (!rateCard) throw new Error('Plowing rate card is not configured');

    const tractor = await this.prisma.tractor.findUnique({ where: { id: job.tractorId } });
    const farmer = await this.prisma.farmer.findUnique({ where: { id: job.farmerId } });
    if (!tractor || !farmer) throw new Error('Job parties are incomplete');

    const owner = await this.prisma.party.findUnique({ where: { id: tractor.ownerPartyId } });
    const driver = await this.prisma.party.findUnique({ where: { id: job.driverId } });
    const sacco = await this.prisma.party.findUnique({ where: { id: farmer.saccoId } });
    const aggregator = await this.prisma.fixedPartySetting.findUnique({ where: { id: 'aggregator' } });
    const platform = await this.prisma.fixedPartySetting.findUnique({ where: { id: 'platform' } });

    const shares = [
      { role: 'TRACTOR_OWNER' as const, partyId: owner?.id, party: owner, amount: rateCard.tractorOwnerPerAcre * job.acres },
      { role: 'DRIVER' as const, partyId: driver?.id, party: driver, amount: rateCard.driverPerAcre * job.acres },
      { role: 'SACCO' as const, partyId: sacco?.id, party: sacco, amount: rateCard.saccoPerAcre * job.acres },
      { role: 'AGGREGATOR' as const, partyId: null, party: aggregator, amount: rateCard.aggregatorPerAcre * job.acres },
      { role: 'PLATFORM' as const, partyId: null, party: platform, amount: rateCard.platformPerAcre * job.acres },
    ];
    if (shares.reduce((sum, share) => sum + share.amount, 0) !== job.totalAmount) {
      await this.prisma.job.update({ where: { id: job.id }, data: { status: 'FAILED' } });
      await this.prisma.payment.update({ where: { id: payment.id }, data: { mismatchReason: 'Split did not add up to job total' } });
      throw new Error('Split amount mismatch');
    }

    for (const share of shares) {
      const split = await this.prisma.split.upsert({
        where: { idempotencyKey: `split:${payment.id}:${share.role}` },
        update: {},
        create: {
          paymentId: payment.id,
          partyId: share.partyId,
          partyRole: share.role,
          amount: share.amount,
          idempotencyKey: `split:${payment.id}:${share.role}`,
          payoutSnapshot: { role: share.role, phone: share.party?.mpesaPayoutNumber || share.party?.phone || null, amount: share.amount },
        },
      });
      if (share.role === 'AGGREGATOR' || share.role === 'PLATFORM') {
        await this.prisma.split.update({ where: { id: split.id }, data: { payoutStatus: 'SUCCESSFUL', payoutReference: `farm:${payment.id}:${share.role}` } });
      } else if (share.party?.mpesaPayoutNumber) {
        const payout = await this.mpesa.b2c(share.party.mpesaPayoutNumber, share.amount, split.id);
        await this.prisma.split.update({ where: { id: split.id }, data: { payoutStatus: 'SUBMITTED', payoutReference: String((payout as any).ConversationID || split.id), payoutDetails: payout as any } });
      }
    }

    await this.prisma.job.update({ where: { id: job.id }, data: { status: 'SPLIT_COMPLETED' } });
    return { success: true, status: 'SPLIT_COMPLETED' };
  }

  @Post('callbacks/b2c-result/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout result' })
  async b2cCallback(@Param('splitId') splitId: string, @Req() req: any, @Headers() headers: Record<string, unknown>) {
    this.verifyCallback(headers);
    const split = await this.prisma.split.findUnique({ where: { id: splitId } });
    if (!split) return { success: true, acknowledged: true };
    const result = req.body?.Result || req.body?.result || {};
    const failed = Number(result.ResultCode ?? 0) !== 0;
    await this.prisma.split.update({ where: { id: split.id }, data: { payoutStatus: failed ? 'FAILED' : 'SUCCESSFUL', resultPayload: req.body, payoutReference: String(result.ConversationID || result.OriginatorConversationID || split.payoutReference || split.id) } });
    return { success: true, acknowledged: true };
  }

  @Post('callbacks/b2c-timeout/:splitId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record an M-Pesa B2C payout timeout' })
  async b2cTimeout(@Param('splitId') splitId: string, @Req() req: any, @Headers() headers: Record<string, unknown>) {
    return this.b2cCallback(splitId, req, headers);
  }
}
