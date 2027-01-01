import { Injectable, Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../common/prisma.service';
import { maskPhoneNumber } from '../common/logging';
import { normalizeKenyanPhone } from '../common/phone';
import { PaymentEventDispatcherService } from './payment-event-dispatcher.service';

function resolveFixedPartyPayoutNumber(
  envNumber: string | undefined,
  storedNumber: string | null | undefined,
  label: string,
): string | null {
  const payoutNumber = envNumber?.trim() || storedNumber;
  return payoutNumber ? normalizeKenyanPhone(payoutNumber, label) : null;
}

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

export function isProcessedStkStatus(status: string) {
  return ['SUCCESS', 'COMPLETED', 'PAID', 'PAYOUT_PROCESSING', 'FAILED', 'CANCELLED', 'TIMEOUT'].includes(status);
}

@Injectable()
export class PaymentOrchestrationService {
  private readonly logger = new Logger(PaymentOrchestrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentEvents?: PaymentEventDispatcherService,
  ) {}

  async processStkCallback(body: StkCallbackBody) {
    const callback = body.Body?.stkCallback;
    const checkoutRequestId = typeof callback?.CheckoutRequestID === 'string'
      ? callback.CheckoutRequestID
      : null;
    let missingPayoutNumber: { role: string; partyId: string | null } | null = null;

    if (!checkoutRequestId) {
      this.logger.warn(`Rejected malformed STK callback: missing CheckoutRequestID data=${JSON.stringify(body)}`);
      return { success: false, acknowledged: true, invalid: true };
    }

    const payment = await this.prisma.payment.findUnique({
      where: { checkoutRequestId },
      include: { job: true },
    });
    if (!payment) {
      this.logger.warn(`Unknown M-Pesa STK callback ignored checkoutRequestId=${checkoutRequestId} data=${JSON.stringify(body)}`);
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
    const mapped = Number.isInteger(resultCode) ? mapStkResult(resultCode) : null;
    this.logger.log(
      `STK CALLBACK INTERPRETED checkoutRequestId=${checkoutRequestId} paymentId=${payment.id} ` +
      `currentStatus=${payment.status} resultCode=${Number.isInteger(resultCode) ? resultCode : 'invalid'} ` +
      `resultDescription=${typeof callback?.ResultDesc === 'string' ? callback.ResultDesc : 'none'} ` +
      `interpretedStatus=${mapped?.status || 'INVALID'} receivedAmount=${Number.isInteger(receivedAmount) ? receivedAmount : 'invalid'} ` +
      `expectedAmount=${payment.amount} receipt=${receiptNumber || 'none'}`,
    );
    const eventKey = createHash('sha256')
      .update(JSON.stringify({
        checkoutRequestId,
        resultCode: Number.isInteger(resultCode) ? resultCode : null,
        receivedAmount: Number.isInteger(receivedAmount) ? receivedAmount : null,
        receiptNumber,
      }))
      .digest('hex');

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.callbackEvent.create({
          data: {
            eventKey: `stk:${eventKey}`,
            type: 'STK',
            paymentId: payment.id,
            payload: body as Prisma.InputJsonValue,
          },
        });

        if (isProcessedStkStatus(payment.status)) {
          this.logger.log(
            `STK CALLBACK DUPLICATE IGNORED paymentId=${payment.id} checkoutRequestId=${checkoutRequestId} ` +
            `currentStatus=${payment.status} callbackResultCode=${Number.isInteger(resultCode) ? resultCode : 'invalid'}`,
          );
          return {
            success: ['SUCCESS', 'COMPLETED', 'PAID', 'PAYOUT_PROCESSING'].includes(payment.status),
            status: payment.status,
            duplicate: true,
          };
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
          return {
            success: false,
            status,
            failureReason: failureReason ?? undefined,
            message,
          };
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

        this.logger.log(
          `STK CALLBACK SUCCESS paymentId=${payment.id} checkoutRequestId=${checkoutRequestId} ` +
          `collected=${receivedAmount} expected=${payment.amount} receipt=${receiptNumber || 'none'}`,
        );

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

        const owner = await tx.party.findUnique({
          where: { id: tractor.ownerPartyId },
          include: { user: { select: { payoutNumber: true } } },
        });
        const driver = await tx.party.findUnique({
          where: { id: job.driverId },
          include: { user: { select: { payoutNumber: true } } },
        });
        const sacco = await tx.party.findUnique({
          where: { id: farmer.saccoId },
          include: { user: { select: { payoutNumber: true } } },
        });
        const aggregator = await tx.fixedPartySetting.findUnique({ where: { id: 'aggregator' } });
        const platform = await tx.fixedPartySetting.findUnique({ where: { id: 'platform' } });
        const aggregatorPayoutNumber = resolveFixedPartyPayoutNumber(
          process.env.AGGREGATOR_MPESA_NUMBER,
          aggregator?.mpesaPayoutNumber,
          'Aggregator payout number',
        );
        const platformPayoutNumber = resolveFixedPartyPayoutNumber(
          process.env.PAYASSURE_MPESA_NUMBER,
          platform?.mpesaPayoutNumber,
          'PayAssure payout number',
        );

        const shares = [
          { role: 'TRACTOR_OWNER' as const, partyId: owner?.id ?? null, party: owner, partyName: owner?.name ?? null, payoutNumber: owner?.user?.payoutNumber ?? owner?.mpesaPayoutNumber ?? null, amount: rateCard.tractorOwnerPerAcre * job.acres, payout: true },
          { role: 'DRIVER' as const, partyId: driver?.id ?? null, party: driver, partyName: driver?.name ?? null, payoutNumber: driver?.user?.payoutNumber ?? driver?.mpesaPayoutNumber ?? null, amount: rateCard.driverPerAcre * job.acres, payout: true },
          { role: 'SACCO' as const, partyId: sacco?.id ?? null, party: sacco, partyName: sacco?.name ?? null, payoutNumber: sacco?.user?.payoutNumber ?? sacco?.mpesaPayoutNumber ?? null, amount: rateCard.saccoPerAcre * job.acres, payout: true },
          { role: 'AGGREGATOR' as const, partyId: null, party: aggregator, partyName: aggregator?.name ?? null, payoutNumber: aggregatorPayoutNumber, amount: rateCard.aggregatorPerAcre * job.acres, payout: rateCard.aggregatorPerAcre > 0 },
          { role: 'PLATFORM' as const, partyId: null, party: platform, partyName: platform?.name ?? null, payoutNumber: platformPayoutNumber, amount: rateCard.platformPerAcre * job.acres, payout: rateCard.platformPerAcre > 0 },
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

        await tx.jobPayoutLog.create({
          data: {
            jobId: job.id,
            paymentId: payment.id,
            eventType: 'PAYOUT_ALLOCATION_CREATED',
            status: 'ALLOCATION_READY',
            collectedAmount: payment.amount,
            allocatedAmount,
            details: {
              jobId: job.id,
              paymentId: payment.id,
              acres: job.acres,
              collectedAmount: payment.amount,
              allocatedAmount,
              difference: payment.amount - allocatedAmount,
              parties: shares.map((share) => ({
                role: share.role,
                partyId: share.partyId,
                partyName: share.partyName,
                payoutNumber: share.payoutNumber,
                amount: share.amount,
                payoutRequired: share.payout,
              })),
            } as Prisma.InputJsonValue,
          },
        });
        this.logger.log(
          `PAYOUT ALLOCATION jobId=${job.id} paymentId=${payment.id} acres=${job.acres} ` +
          `collected=${payment.amount} allocated=${allocatedAmount} difference=${payment.amount - allocatedAmount} ` +
          JSON.stringify(shares.map((share) => ({
            role: share.role,
            partyId: share.partyId,
            partyName: share.partyName,
            payoutNumber: share.payoutNumber ? maskPhoneNumber(share.payoutNumber) : null,
            amount: share.amount,
            payoutRequired: share.payout,
          }))),
        );

        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: 'PAID',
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
                partyId: share.partyId,
                partyName: share.partyName,
                payoutNumber: share.payoutNumber,
                payoutRequired: share.payout,
                acres: job.acres,
                totalAmount: payment.amount,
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
            if (!share.payoutNumber) {
              missingPayoutNumber = { role: share.role, partyId: share.partyId };
              await tx.payout.create({
                data: {
                  splitId: split.id,
                  status: 'REQUIRES_REVIEW',
                  amount: share.amount,
                  phoneSnapshot: null,
                  payoutDetails: {
                    reason: 'Recipient payout number is missing',
                    partyId: share.partyId,
                    partyName: share.partyName,
                    role: share.role,
                  },
                },
              });
              await tx.jobPayoutLog.create({
                data: {
                  jobId: job.id,
                  paymentId: payment.id,
                  payoutId: null,
                  eventType: 'PAYOUT_NUMBER_MISSING',
                  status: 'REQUIRES_REVIEW',
                  collectedAmount: payment.amount,
                  allocatedAmount,
                  payoutAmount: share.amount,
                  partyRole: share.role,
                  partyId: share.partyId,
                  partyName: share.partyName,
                  payoutNumber: null,
                  details: {
                    reason: 'Recipient payout number is missing',
                    role: share.role,
                    partyId: share.partyId,
                    partyName: share.partyName,
                    amount: share.amount,
                  } as Prisma.InputJsonValue,
                },
              });
              this.logger.warn(
                `PAYOUT NUMBER MISSING jobId=${job.id} paymentId=${payment.id} role=${share.role} ` +
                `partyId=${share.partyId || 'none'} partyName=${share.partyName || 'none'} amount=${share.amount}`,
              );
              continue;
            }

            const payout = await tx.payout.upsert({
              where: { splitId: split.id },
              update: {},
              create: {
                splitId: split.id,
                status: 'QUEUED',
                amount: share.amount,
                phoneSnapshot: share.payoutNumber,
              },
            });
            await tx.jobPayoutLog.create({
              data: {
                jobId: job.id,
                paymentId: payment.id,
                payoutId: payout.id,
                eventType: 'PAYOUT_QUEUED',
                status: 'QUEUED',
                collectedAmount: payment.amount,
                allocatedAmount,
                payoutAmount: share.amount,
                partyRole: share.role,
                partyId: share.partyId,
                partyName: share.partyName,
                payoutNumber: share.payoutNumber,
                details: {
                  role: share.role,
                  partyId: share.partyId,
                  partyName: share.partyName,
                  payoutNumber: share.payoutNumber,
                  amount: share.amount,
                  acres: job.acres,
                  collectedAmount: payment.amount,
                  allocatedAmount,
                } as Prisma.InputJsonValue,
              },
            });
            this.logger.log(
              `PAYOUT QUEUE jobId=${job.id} paymentId=${payment.id} payoutId=${payout.id} role=${share.role} ` +
              `partyId=${share.partyId || 'none'} partyName=${share.partyName || 'none'} ` +
              `payoutNumber=${maskPhoneNumber(share.payoutNumber)} amount=${share.amount}`,
            );
          }
        }

        await tx.job.update({ where: { id: job.id }, data: { status: 'SPLIT_COMPLETED' } });
        return {
          success: true,
          status: 'SPLIT_COMPLETED',
          receiptNumber: receiptNumber || undefined,
        };
      }, { maxWait: 10_000, timeout: 30_000 });

      if (this.paymentEvents) {
        const payoutNumberMissing = missingPayoutNumber as { role: string; partyId: string | null } | null;
        if ('status' in result &&
            (result.status === 'FAILED' || result.status === 'CANCELLED' || result.status === 'TIMEOUT')) {
          await this.paymentEvents.emit({
            paymentId: payment.id,
            eventType: result.status === 'CANCELLED'
              ? 'payment.cancelled'
              : result.status === 'TIMEOUT'
                ? 'payment.timeout'
                : 'payment.failed',
            status: result.status,
            message: 'message' in result && typeof result.message === 'string'
              ? result.message
              : result.status === 'CANCELLED'
                ? 'Payment cancelled by the customer.'
                : result.status === 'TIMEOUT'
                  ? 'The payment prompt timed out.'
                  : 'The payment failed.',
            failureStage: 'payment',
            failureReason: 'failureReason' in result && typeof result.failureReason === 'string'
              ? result.failureReason
              : result.status === 'CANCELLED'
                ? 'CUSTOMER_CANCELLED'
                : result.status === 'TIMEOUT'
                  ? 'PROMPT_TIMEOUT'
                  : 'DARAJA_ERROR',
          });
        } else if ('mismatch' in result && result.mismatch) {
          await this.paymentEvents.emit({
            paymentId: payment.id,
            eventType: 'payment.failed',
            status: 'FAILED',
            message: 'The collected amount did not match the job total.',
            failureStage: 'payment',
            failureReason: 'M-PESA_AMOUNT_MISMATCH',
          });
        } else if (result.status === 'SPLIT_COMPLETED') {
          await this.paymentEvents.emit({
            paymentId: payment.id,
            eventType: 'payment.paid',
            status: 'PAID',
            message: 'Payment received, waiting for PayAssure to split.',
            receiptNumber: 'receiptNumber' in result ? result.receiptNumber : undefined,
          });
          await this.paymentEvents.emit({
            paymentId: payment.id,
            eventType: 'payment.payout_processing',
            status: 'PAYOUT_PROCESSING',
            message: 'PayAssure is processing the payout.',
          });
          if (payoutNumberMissing) {
            await this.paymentEvents.emit({
              paymentId: payment.id,
              eventType: 'payment.failed',
              status: 'FAILED',
              message: 'The payout failed because a recipient payout number is missing.',
              failureStage: 'payout',
              failureReason: `Missing payout number for ${payoutNumberMissing.role}`,
            });
          }
        }
      }
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { success: true, acknowledged: true, duplicate: true };
      }
      if (this.paymentEvents) {
        await this.paymentEvents.emit({
          paymentId: payment.id,
          eventType: 'payment.failed',
          status: 'FAILED',
          message: 'The payment split failed.',
          failureStage: 'split',
          failureReason: error instanceof Error ? error.message : 'Payment split failed',
        });
      }
      throw error;
    }
  }
}
