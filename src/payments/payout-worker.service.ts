import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';

@Injectable()
export class PayoutWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PayoutWorkerService.name);
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mpesa: MpesaService,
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
        include: { split: true },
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
          continue;
        }

        try {
          const response = await this.mpesa.b2c(
            payout.phoneSnapshot,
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
            continue;
          }
          await this.prisma.$transaction(async (tx) => {
            await tx.payout.update({
              where: { id: payout.id },
              data: {
                status: 'QUEUED',
                claimedAt: null,
                leaseExpiresAt: null,
                nextRetryAt: new Date(Date.now() + 60_000),
              },
            });
            await tx.payoutAttempt.create({
              data: {
                payoutId: payout.id,
                attemptKey: `payout:${payout.id}:attempt:${payout.attemptCount + 1}`,
                status: 'QUEUED',
                errorMessage: message,
              },
            });
          });
          this.logger.warn(`Payout ${payout.id} dispatch failed and was queued for retry`);
        }
      }
    } finally {
      this.processing = false;
    }
  }
}
