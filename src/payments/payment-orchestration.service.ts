import { Injectable, Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../common/prisma.service';

interface StkCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: unknown;
      CheckoutRequestID?: unknown;
      ResultCode?: unknown;
      ResultDesc?: unknown;
      CallbackMetadata?: {
        Item?: Array<{ Name?: unknown; Value?: unknown }>;
      };
    };
  };
}

export function mapStkResult(resultCode: number) {
  if (resultCode === 0) return { status: 'SUCCESS', failureReason: null, message: 'Payment succeeded' };
  if (resultCode === 1032) return { status: 'CANCELLED', failureReason: 'CUSTOMER_CANCELLED', message: 'Payment cancelled by the customer.' };
  if (resultCode === 1037) return { status: 'TIMEOUT', failureReason: 'PROMPT_TIMEOUT', message: 'The payment prompt timed out.' };
  if (resultCode === 1) return { status: 'FAILED', failureReason: 'INSUFFICIENT_FUNDS', message: 'The payment failed because of insufficient funds.' };
  if (resultCode === 2001) return { status: 'FAILED', failureReason: 'WRONG_PIN', message: 'The payment failed because of an incorrect PIN.' };
  return { status: 'FAILED', failureReason: 'DARAJA_ERROR', message: 'The payment failed.' };
}

@Injectable()
export class PaymentOrchestrationService {
  private readonly logger = new Logger(PaymentOrchestrationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async processStkCallback(body: StkCallbackBody) {
    const callback = body.Body?.stkCallback;
    const checkoutRequestId = typeof callback?.CheckoutRequestID === 'string'
      ? callback.CheckoutRequestID
      : null;

    if (!checkoutRequestId) {
      this.logger.warn('Rejected malformed STK callback: missing CheckoutRequestID');
      return { success: false, acknowledged: true, invalid: true };
    }

    const payment = await this.prisma.payment.findUnique({
      where: { checkoutRequestId },
      include: { job: true },
    });
    if (!payment) {
      return { success: true, acknowledged: true };
    }

    const items = Array.isArray(callback?.CallbackMetadata?.Item)
      ? callback.CallbackMetadata?.Item || []
      : [];
    const amountItem = items.find((item) => item.Name === 'Amount');
    const receiptItem = items.find((item) => item.Name === 'MpesaReceiptNumber');
    const receivedAmount = Number(amountItem?.Value);
    const receiptNumber = typeof receiptItem?.Value === 'string' || typeof receiptItem?.Value === 'number'
      ? String(receiptItem.Value)
      : null;
    const resultCode = Number(callback?.ResultCode);
    const eventKey = createHash('sha256')
      .update(JSON.stringify({
        checkoutRequestId,
        resultCode: Number.isInteger(resultCode) ? resultCode : null,
        receivedAmount: Number.isInteger(receivedAmount) ? receivedAmount : null,
        receiptNumber,
      }))
      .digest('hex');

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.callbackEvent.create({
          data: {
            eventKey: `stk:${eventKey}`,
            type: 'STK',
            paymentId: payment.id,
            payload: body as Prisma.InputJsonValue,
          },
        });

        if (['SUCCESS', 'FAILED', 'CANCELLED', 'TIMEOUT'].includes(payment.status)) {
          return { success: payment.status === 'SUCCESS', status: payment.status, duplicate: true };
        }

        if (!Number.isInteger(resultCode) || resultCode !== 0) {
          const mapped = mapStkResult(resultCode);
          const status = mapped.status;
          const failureReason = mapped.failureReason;
          const message = mapped.failureReason === 'DARAJA_ERROR' && typeof callback?.ResultDesc === 'string'
            ? callback.ResultDesc
            : mapped.message;
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: status as PaymentStatus,
              receivedAmount: Number.isInteger(receivedAmount) ? receivedAmount : null,
              rawCallbackPayload: body as Prisma.InputJsonValue,
              callbackReceivedAt: new Date(),
              mismatchReason: 'STK collection failed',
              failureReason,
              statusMessage: message,
              resultCode: Number.isInteger(resultCode) ? resultCode : null,
              completedAt: new Date(),
            },
          });
          await tx.job.update({ where: { id: payment.jobId }, data: { status: 'FAILED' } });
          await tx.reconciliationDiscrepancy.create({
            data: {
              jobId: payment.jobId,
              paymentId: payment.id,
              type: 'STK_COLLECTION_FAILED',
              details: {
                resultCode,
                resultDescription: callback?.ResultDesc || null,
              },
            },
          });
          return { success: false, status };
        }

        if (!Number.isInteger(receivedAmount) || receivedAmount !== payment.amount) {
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: 'FAILED',
              receivedAmount: Number.isInteger(receivedAmount) ? receivedAmount : null,
              mismatchReason: 'M-Pesa amount did not match job total',
              rawCallbackPayload: body as Prisma.InputJsonValue,
              callbackReceivedAt: new Date(),
            },
          });
          await tx.job.update({ where: { id: payment.jobId }, data: { status: 'FAILED' } });
          await tx.reconciliationDiscrepancy.create({
            data: {
              jobId: payment.jobId,
              paymentId: payment.id,
              type: 'STK_AMOUNT_MISMATCH',
              details: { expectedAmount: payment.amount, receivedAmount: Number.isInteger(receivedAmount) ? receivedAmount : null },
            },
          });
          return { success: false, status: 'FAILED', mismatch: true };
        }

        if (receiptNumber) {
          const existingReceipt = await tx.payment.findUnique({ where: { receiptNumber } });
          if (existingReceipt && existingReceipt.id !== payment.id) {
            await tx.reconciliationDiscrepancy.create({
              data: {
                jobId: payment.jobId,
                paymentId: payment.id,
                type: 'DUPLICATE_MPESA_RECEIPT',
                details: { receiptNumber, existingPaymentId: existingReceipt.id },
              },
            });
            throw new Error('Duplicate M-Pesa receipt');
          }
        }

        const job = await tx.job.findUnique({ where: { id: payment.jobId } });
        if (!job) {
          throw new Error('Payment job was not found');
        }

        const rateCard = await tx.rateCard.findFirst({
          where: { serviceType: 'plowing', effectiveTo: null },
          orderBy: { effectiveFrom: 'desc' },
        });
        if (!rateCard) {
          throw new Error('Plowing rate card is not configured');
        }

        const tractor = await tx.tractor.findUnique({ where: { id: job.tractorId } });
        const farmer = await tx.farmer.findUnique({ where: { id: job.farmerId } });
        if (!tractor || !farmer) {
          throw new Error('Job parties are incomplete');
        }

        const owner = await tx.party.findUnique({ where: { id: tractor.ownerPartyId } });
        const driver = await tx.party.findUnique({ where: { id: job.driverId } });
        const sacco = await tx.party.findUnique({ where: { id: farmer.saccoId } });
        const aggregator = await tx.fixedPartySetting.findUnique({ where: { id: 'aggregator' } });
        const platform = await tx.fixedPartySetting.findUnique({ where: { id: 'platform' } });

        const shares = [
          { role: 'TRACTOR_OWNER' as const, partyId: owner?.id ?? null, party: owner, amount: rateCard.tractorOwnerPerAcre * job.acres, payout: true },
          { role: 'DRIVER' as const, partyId: driver?.id ?? null, party: driver, amount: rateCard.driverPerAcre * job.acres, payout: true },
          { role: 'SACCO' as const, partyId: sacco?.id ?? null, party: sacco, amount: rateCard.saccoPerAcre * job.acres, payout: true },
          { role: 'AGGREGATOR' as const, partyId: null, party: aggregator, amount: rateCard.aggregatorPerAcre * job.acres, payout: false },
          { role: 'PLATFORM' as const, partyId: null, party: platform, amount: rateCard.platformPerAcre * job.acres, payout: false },
        ];
        const allocatedAmount = shares.reduce((sum, share) => sum + share.amount, 0);
        if (allocatedAmount !== payment.amount) {
          await tx.reconciliationDiscrepancy.create({
            data: {
              jobId: job.id,
              paymentId: payment.id,
              type: 'ALLOCATION_AMOUNT_MISMATCH',
              details: { collectedAmount: payment.amount, allocatedAmount },
            },
          });
          throw new Error('Split amount mismatch');
        }

        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: 'SUCCESS',
            expectedAmount: payment.amount,
            receivedAmount,
            receiptNumber: receiptNumber || undefined,
            rawCallbackPayload: body as Prisma.InputJsonValue,
            callbackReceivedAt: new Date(),
            mismatchReason: null,
            statusMessage: 'Payment succeeded',
            completedAt: new Date(),
            resultCode: 0,
          },
        });

        await tx.job.update({ where: { id: job.id }, data: { status: 'PAID' } });

        await tx.ledgerEntry.createMany({
          data: [
            {
              paymentId: payment.id,
              entryType: 'CUSTOMER_COLLECTION',
              account: 'MPESA_CLEARING',
              direction: 'DEBIT',
              amount: payment.amount,
              sourceReference: `STK:${checkoutRequestId}`,
              correlationId: job.id,
            },
            {
              paymentId: payment.id,
              entryType: 'CUSTOMER_COLLECTION',
              account: 'CUSTOMER_PAYMENT_LIABILITY',
              direction: 'CREDIT',
              amount: payment.amount,
              sourceReference: `STK:${checkoutRequestId}`,
              correlationId: job.id,
            },
          ],
        });

        for (const share of shares) {
          const split = await tx.split.upsert({
            where: { idempotencyKey: `split:${payment.id}:${share.role}` },
            update: {},
            create: {
              paymentId: payment.id,
              partyId: share.partyId,
              partyRole: share.role,
              amount: share.amount,
              idempotencyKey: `split:${payment.id}:${share.role}`,
              payoutStatus: 'PENDING',
              payoutSnapshot: {
                role: share.role,
                amount: share.amount,
              },
            },
          });

          await tx.ledgerEntry.create({
            data: {
              paymentId: payment.id,
              splitId: split.id,
              partyRole: share.role,
              entryType: 'ALLOCATION',
              account: share.payout ? 'PAYMENT_SETTLEMENT' : 'INTERNAL_PARTY_HOLD',
              direction: 'CREDIT',
              amount: share.amount,
              sourceReference: `ALLOCATION:${payment.id}:${share.role}`,
              correlationId: job.id,
            },
          });

          if (share.payout) {
            if (!share.party?.mpesaPayoutNumber) {
              await tx.payout.create({
                data: {
                  splitId: split.id,
                  status: 'REQUIRES_REVIEW',
                  amount: share.amount,
                  phoneSnapshot: null,
                  payoutDetails: { reason: 'Recipient payout number is missing' },
                },
              });
              continue;
            }

            await tx.payout.upsert({
              where: { splitId: split.id },
              update: {},
              create: {
                splitId: split.id,
                status: 'QUEUED',
                amount: share.amount,
                phoneSnapshot: share.party.mpesaPayoutNumber,
              },
            });
          }
        }

        await tx.job.update({ where: { id: job.id }, data: { status: 'SPLIT_COMPLETED' } });
        return { success: true, status: 'SPLIT_COMPLETED' };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { success: true, acknowledged: true, duplicate: true };
      }
      throw error;
    }
  }
}
