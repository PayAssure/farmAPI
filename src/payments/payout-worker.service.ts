import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { maskPhoneNumber } from '../common/logging';
import { MpesaService } from './mpesa.service';
import { PaymentEventDispatcherService } from './payment-event-dispatcher.service';

@Injectable()
export class PayoutWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PayoutWorkerService.name);
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mpesa: MpesaService,
    private readonly paymentEvents: PaymentEventDispatcherService,
  ) {}

  onModuleInit() {
    void this.processQueue();
    this.timer = setInterval(() => {
      void this.processQueue();
    }, 10_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async recoverAbandonedLeases() {
    await this.prisma.payout.updateMany({
      where: {
        status: 'PROCESSING',
        leaseExpiresAt: { lt: new Date() },
      },
      data: {
        status: 'QUEUED',
        claimedAt: null,
        leaseExpiresAt: null,
        nextRetryAt: new Date(),
      },
    });
  }

  async processQueue() {
    if (this.processing) return;
    this.processing = true;
    try {
      await this.recoverAbandonedLeases();
      const now = new Date();
      const payouts = await this.prisma.payout.findMany({
        where: {
          OR: [
            { status: 'QUEUED', nextRetryAt: null },
            { status: 'QUEUED', nextRetryAt: { lte: now } },
            { status: 'PENDING', nextRetryAt: null },
            { status: 'PENDING', nextRetryAt: { lte: now } },
          ],
        },
        include: {
          split: {
            include: {
              payment: { select: { id: true, jobId: true, amount: true } },
              party: {
                include: {
                  user: { select: { payoutNumber: true } },
                },
              },
            },
          },
        },
        take: 10,
        orderBy: { createdAt: 'asc' },
      });

      for (const payout of payouts) {
        const leaseExpiresAt = new Date(Date.now() + 90_000);
        const claimed = await this.prisma.payout.updateMany({
          where: {
            id: payout.id,
            status: { in: ['QUEUED', 'PENDING'] },
          },
          data: {
            status: 'PROCESSING',
            claimedAt: new Date(),
            leaseExpiresAt,
            attemptCount: { increment: 1 },
          },
        });
        if (claimed.count !== 1) continue;

        if (!payout.phoneSnapshot) {
          await this.prisma.payout.update({
            where: { id: payout.id },
            data: {
              status: 'REQUIRES_REVIEW',
              claimedAt: null,
              leaseExpiresAt: null,
              payoutDetails: { reason: 'Recipient payout number is missing' },
            },
          });
          await this.prisma.split.update({
            where: { id: payout.splitId },
            data: {
              payoutStatus: 'REQUIRES_REVIEW',
              payoutDetails: { reason: 'Recipient payout number is missing' },
            },
          });
          await this.prisma.payment.update({
            where: { id: payout.split.paymentId },
            data: {
              status: 'FAILED',
              failureStage: 'payout',
              failureReason: 'Missing payout number',
              statusMessage: 'The payout failed because a recipient payout number is missing.',
              completedAt: new Date(),
            },
          });
          await this.prisma.jobPayoutLog.create({
            data: {
              jobId: payout.split.payment.jobId,
              paymentId: payout.split.payment.id,
              payoutId: payout.id,
              eventType: 'PAYOUT_NUMBER_MISSING',
              status: 'REQUIRES_REVIEW',
              collectedAmount: payout.split.payment.amount,
              payoutAmount: payout.amount,
              partyRole: payout.split.partyRole,
              partyId: payout.split.partyId,
              partyName: payout.split.party?.name ?? null,
              payoutNumber: null,
              details: { reason: 'Recipient payout number is missing' } as Prisma.InputJsonValue,
            },
          });
          this.logger.warn(
            `PAYOUT NUMBER MISSING payoutId=${payout.id} jobId=${payout.split.payment.jobId} ` +
            `paymentId=${payout.split.payment.id} role=${payout.split.partyRole} amount=${payout.amount}`,
          );
          await this.paymentEvents.emit({
            paymentId: payout.split.paymentId,
            eventType: 'payment.failed',
            status: 'FAILED',
            message: 'The payout failed because a recipient payout number is missing.',
            failureStage: 'payout',
            failureReason: `Missing payout number for ${payout.split.partyRole}`,
          });
          continue;
        }

        const payoutPhone = payout.phoneSnapshot;
        try {
          const response = await this.mpesa.b2c(
            payoutPhone,
            payout.amount,
            payout.splitId,
          );
          const conversationId = typeof response.ConversationID === 'string'
            ? response.ConversationID
            : null;
          const originatorId = typeof response.OriginatorConversationID === 'string'
            ? response.OriginatorConversationID
            : null;

          await this.prisma.$transaction(async (tx) => {
            await tx.payout.update({
              where: { id: payout.id },
              data: {
                status: 'SUBMITTED',
                providerConversationId: conversationId || undefined,
                providerOriginatorId: originatorId || undefined,
                payoutDetails: response as Prisma.InputJsonValue,
                dispatchedAt: new Date(),
                claimedAt: null,
                leaseExpiresAt: null,
              },
            });
            await tx.split.update({
              where: { id: payout.splitId },
              data: {
                payoutStatus: 'SUBMITTED',
                payoutReference: conversationId || payout.splitId,
                payoutDetails: response as Prisma.InputJsonValue,
              },
            });
            await tx.payoutAttempt.create({
              data: {
                payoutId: payout.id,
                attemptKey: `payout:${payout.id}:attempt:${payout.attemptCount + 1}`,
                status: 'SUBMITTED',
                providerResponse: response as Prisma.InputJsonValue,
              },
            });
            await tx.jobPayoutLog.create({
              data: {
                jobId: payout.split.payment.jobId,
                paymentId: payout.split.payment.id,
                payoutId: payout.id,
                eventType: 'PAYOUT_DISPATCHED',
                status: 'SUBMITTED',
                collectedAmount: payout.split.payment.amount,
                payoutAmount: payout.amount,
                partyRole: payout.split.partyRole,
                partyId: payout.split.partyId,
                partyName: payout.split.party?.name ?? null,
                payoutNumber: payout.phoneSnapshot,
                details: {
                  role: payout.split.partyRole,
                  partyId: payout.split.partyId,
                  partyName: payout.split.party?.name ?? null,
                  payoutNumber: payout.phoneSnapshot,
                  amount: payout.amount,
                  attemptCount: payout.attemptCount + 1,
                  conversationId,
                  originatorId,
                  providerResponse: response,
                } as Prisma.InputJsonValue,
              },
            });
            this.logger.log(
              `PAYOUT DISPATCHED payoutId=${payout.id} jobId=${payout.split.payment.jobId} ` +
              `paymentId=${payout.split.payment.id} role=${payout.split.partyRole} ` +
              `partyId=${payout.split.partyId || 'none'} partyName=${payout.split.party?.name || 'none'} ` +
              `payoutNumber=${maskPhoneNumber(payoutPhone)} amount=${payout.amount} ` +
              `conversationId=${conversationId || 'none'} originatorId=${originatorId || 'none'}`,
            );
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'M-Pesa payout dispatch failed';
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            await this.prisma.payout.update({
              where: { id: payout.id },
              data: {
                status: 'REQUIRES_REVIEW',
                claimedAt: null,
                leaseExpiresAt: null,
                payoutDetails: { reason: 'Provider response or payout reference conflict', error: message },
              },
            });
            await this.prisma.split.update({
              where: { id: payout.splitId },
              data: {
                payoutStatus: 'REQUIRES_REVIEW',
                payoutDetails: { reason: 'Provider response or payout reference conflict', error: message },
              },
            });
            await this.prisma.payment.update({
              where: { id: payout.split.paymentId },
              data: {
                status: 'FAILED',
                failureStage: 'payout',
                failureReason: message,
                statusMessage: 'The payout failed and requires review.',
                completedAt: new Date(),
              },
            });
            await this.prisma.jobPayoutLog.create({
              data: {
                jobId: payout.split.payment.jobId,
                paymentId: payout.split.payment.id,
                payoutId: payout.id,
                eventType: 'PAYOUT_DISPATCH_REVIEW',
                status: 'REQUIRES_REVIEW',
                collectedAmount: payout.split.payment.amount,
                payoutAmount: payout.amount,
                partyRole: payout.split.partyRole,
                partyId: payout.split.partyId,
                partyName: payout.split.party?.name ?? null,
                payoutNumber: payout.phoneSnapshot,
                details: { reason: 'Provider response or payout reference conflict', error: message } as Prisma.InputJsonValue,
              },
            });
            this.logger.error(
              `PAYOUT REQUIRES REVIEW payoutId=${payout.id} jobId=${payout.split.payment.jobId} ` +
              `paymentId=${payout.split.payment.id} role=${payout.split.partyRole} ` +
              `payoutNumber=${maskPhoneNumber(payoutPhone)} amount=${payout.amount} error=${message}`,
            );
            await this.paymentEvents.emit({
              paymentId: payout.split.paymentId,
              eventType: 'payment.failed',
              status: 'FAILED',
              message: 'The payout failed and requires review.',
              failureStage: 'payout',
              failureReason: message,
            });
            continue;
          }
          await this.prisma.$transaction(async (tx) => {
            const exhausted = payout.attemptCount >= 5;
            await tx.payout.update({
              where: { id: payout.id },
              data: {
                status: exhausted ? 'FAILED' : 'QUEUED',
                claimedAt: null,
                leaseExpiresAt: null,
                nextRetryAt: exhausted ? null : new Date(Date.now() + 60_000),
              },
            });
            if (exhausted) {
              await tx.split.update({
                where: { id: payout.splitId },
                data: {
                  payoutStatus: 'FAILED',
                  payoutDetails: { reason: 'Maximum payout retry attempts reached', error: message },
                },
              });
              await tx.payment.update({
                where: { id: payout.split.paymentId },
                data: {
                  status: 'FAILED',
                  failureStage: 'payout',
                  failureReason: message,
                  statusMessage: 'The payout failed after the maximum retry attempts.',
                  completedAt: new Date(),
                },
              });
            }
            await tx.payoutAttempt.create({
              data: {
                payoutId: payout.id,
                attemptKey: `payout:${payout.id}:attempt:${payout.attemptCount + 1}`,
                status: exhausted ? 'FAILED' : 'QUEUED',
                errorMessage: message,
              },
            });
            await tx.jobPayoutLog.create({
              data: {
                jobId: payout.split.payment.jobId,
                paymentId: payout.split.payment.id,
                payoutId: payout.id,
                eventType: 'PAYOUT_DISPATCH_FAILED',
                status: exhausted ? 'FAILED' : 'QUEUED',
                collectedAmount: payout.split.payment.amount,
                payoutAmount: payout.amount,
                partyRole: payout.split.partyRole,
                partyId: payout.split.partyId,
                partyName: payout.split.party?.name ?? null,
                payoutNumber: payout.phoneSnapshot,
                details: {
                  error: message,
                  retryAt: exhausted ? null : new Date(Date.now() + 60_000).toISOString(),
                  attemptCount: payout.attemptCount + 1,
                } as Prisma.InputJsonValue,
              },
            });
            if (exhausted) {
              await tx.job.update({
                where: { id: payout.split.payment.jobId },
                data: { status: 'FAILED' },
              });
            }
          });
          if (payout.attemptCount >= 5) {
            await this.paymentEvents.emit({
              paymentId: payout.split.paymentId,
              eventType: 'payment.failed',
              status: 'FAILED',
              message: 'The payout failed after the maximum retry attempts.',
              failureStage: 'payout',
              failureReason: message,
            });
          }
          this.logger.warn(
            `PAYOUT DISPATCH FAILED payoutId=${payout.id} jobId=${payout.split.payment.jobId} ` +
            `paymentId=${payout.split.payment.id} role=${payout.split.partyRole} ` +
            `payoutNumber=${maskPhoneNumber(payoutPhone)} amount=${payout.amount} ` +
            `${payout.attemptCount >= 5 ? 'retry=no attempts exhausted' : 'retryIn=60s'} error=${message}`,
          );
        }
      }
    } finally {
      this.processing = false;
    }
  }
}
