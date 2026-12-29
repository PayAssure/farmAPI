import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { PrismaService } from '../common/prisma.service';

export function createPaymentWebhookSignature(timestamp: string, rawBody: string, secret: string) {
  return `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;
}

export type PaymentEventType =
  | 'payment.prompt_sent'
  | 'payment.paid'
  | 'payment.payout_processing'
  | 'payment.completed'
  | 'payment.failed'
  | 'payment.cancelled'
  | 'payment.timeout';

export interface PaymentEventInput {
  paymentId: string;
  eventType: PaymentEventType;
  status: string;
  message: string;
  failureStage?: string;
  failureReason?: string;
  receiptNumber?: string;
}

@Injectable()
export class PaymentEventDispatcherService implements OnModuleDestroy {
  private readonly logger = new Logger(PaymentEventDispatcherService.name);
  private readonly activePayments = new Set<string>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly finalEventTypes = new Set<PaymentEventType>([
    'payment.completed',
    'payment.failed',
    'payment.cancelled',
    'payment.timeout',
  ]);
  private readonly maxAttempts = 5;

  constructor(private readonly prisma: PrismaService) {}

  onModuleDestroy() {
    for (const timer of this.timers) clearTimeout(timer);
  }

  async emit(input: PaymentEventInput) {
    const event = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { id: input.paymentId },
        select: { id: true, status: true, receiptNumber: true },
      });
      if (!payment) return null;

      if (['FAILED', 'CANCELLED', 'TIMEOUT', 'COMPLETED', 'SUCCESS'].includes(payment.status) &&
          !this.finalEventTypes.has(input.eventType)) {
        return null;
      }

      if (this.finalEventTypes.has(input.eventType) &&
          ['FAILED', 'CANCELLED', 'TIMEOUT', 'COMPLETED', 'SUCCESS'].includes(payment.status) &&
          payment.status !== input.status) {
        this.logger.warn(
          `Ignored stale final webhook eventType=${input.eventType} inputStatus=${input.status} ` +
          `currentStatus=${payment.status} paymentId=${input.paymentId}`,
        );
        return null;
      }

      const existing = await tx.paymentEvent.findFirst({
        where: { paymentId: input.paymentId, eventType: input.eventType },
        orderBy: { sequence: 'asc' },
      });
      if (existing) return existing;

      const lastEvent = await tx.paymentEvent.findFirst({
        where: { paymentId: input.paymentId },
        orderBy: { sequence: 'desc' },
        select: { sequence: true },
      });
      const timestamp = new Date();
      const created = await tx.paymentEvent.create({
        data: {
          eventId: randomUUID(),
          paymentId: input.paymentId,
          eventType: input.eventType,
          sequence: (lastEvent?.sequence ?? 0) + 1,
          status: input.status,
          message: input.message,
          failureStage: input.failureStage ?? null,
          failureReason: input.failureReason ?? null,
          receiptNumber: input.receiptNumber ?? payment.receiptNumber ?? null,
          timestamp,
        },
      });

      await tx.payment.update({
        where: { id: input.paymentId },
        data: {
          status: input.status as never,
          statusMessage: input.message,
          failureStage: input.failureStage ?? null,
          failureReason: input.failureReason ?? null,
          receiptNumber: input.receiptNumber ?? payment.receiptNumber ?? undefined,
          ...(this.finalEventTypes.has(input.eventType)
            ? { completedAt: timestamp }
            : {}),
        },
      });
      return created;
    });

    if (event) {
      this.logger.log(
        `PAYMENT EVENT STORED eventId=${event.eventId} eventType=${event.eventType} ` +
        `paymentId=${event.paymentId} sequence=${event.sequence} status=${event.status} ` +
        `message=${event.message}${event.failureReason ? ` failureReason=${event.failureReason}` : ''}`,
      );
      void this.processPaymentQueue(input.paymentId);
    }
    return event;
  }

  async replay(paymentId: string) {
    return this.prisma.paymentEvent.findMany({
      where: { paymentId },
      orderBy: { sequence: 'asc' },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
  }

  private async processPaymentQueue(paymentId: string) {
    if (this.activePayments.has(paymentId)) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        void this.processPaymentQueue(paymentId);
      }, 100);
      this.timers.add(timer);
      return;
    }
    this.activePayments.add(paymentId);
    try {
      const events = await this.prisma.paymentEvent.findMany({
        where: { paymentId, deliveredAt: null },
        orderBy: { sequence: 'asc' },
      });

      for (const event of events) {
        await this.deliverEvent(event);
      }
    } catch (error) {
      this.logger.error(`Payment event queue failed for ${paymentId}`, error instanceof Error ? error.stack : String(error));
    } finally {
      this.activePayments.delete(paymentId);
    }
  }

  private async deliverEvent(event: { id: string; eventId: string; paymentId: string; eventType: string; sequence: number; status: string; message: string; failureStage: string | null; failureReason: string | null; receiptNumber: string | null; timestamp: Date }) {
    let attempts = await this.prisma.paymentEventDelivery.findMany({
      where: { eventId: event.id },
      orderBy: { attemptNumber: 'desc' },
      take: 1,
    });
    let attemptNumber = (attempts[0]?.attemptNumber ?? 0) + 1;

    while (attemptNumber <= this.maxAttempts) {
      const body = {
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
      };
      const rawBody = JSON.stringify(body);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const secret = process.env.PAYMENT_WEBHOOK_SECRET || '';
      const signature = createPaymentWebhookSignature(timestamp, rawBody, secret);
      const url = process.env.NEXTJS_PAYMENT_WEBHOOK_URL;

      let httpStatus: number | null = null;
      let success = false;
      let errorMessage: string | null = null;
      this.logger.log(
        `WEBHOOK ATTEMPT eventId=${event.eventId} eventType=${event.eventType} ` +
        `paymentId=${event.paymentId} sequence=${event.sequence} attempt=${attemptNumber}/${this.maxAttempts} ` +
        `url=${url || 'not-configured'} data=${rawBody}`,
      );
      if (!url || !secret) {
        errorMessage = 'Payment webhook URL or secret is not configured';
      } else {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-payassure-signature': signature,
              'x-payassure-timestamp': timestamp,
              'x-payassure-event-id': event.eventId,
            },
            body: rawBody,
            signal: AbortSignal.timeout(10_000),
          });
          httpStatus = response.status;
          success = response.ok;
          if (!success) {
            let responseText = '';
            try {
              responseText = (await response.text()).slice(0, 500);
            } catch {
              responseText = '';
            }
            errorMessage = `Webhook returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`;
          }
        } catch (error) {
          errorMessage = error instanceof Error ? error.message : 'Webhook request failed';
        }
      }

      if (success) {
        this.logger.log(
          `WEBHOOK DELIVERED eventId=${event.eventId} eventType=${event.eventType} ` +
          `paymentId=${event.paymentId} sequence=${event.sequence} attempt=${attemptNumber} ` +
          `url=${url || 'not-configured'} httpStatus=${httpStatus}`,
        );
      } else {
        this.logger.error(
          `WEBHOOK FAILED eventId=${event.eventId} eventType=${event.eventType} ` +
          `paymentId=${event.paymentId} sequence=${event.sequence} attempt=${attemptNumber}/${this.maxAttempts} ` +
          `url=${url || 'not-configured'} httpStatus=${httpStatus ?? 'none'} reason=${errorMessage}`,
        );
      }

      await this.prisma.paymentEventDelivery.create({
        data: {
          eventId: event.id,
          attemptNumber,
          httpStatus,
          success,
          errorMessage,
        },
      });

      if (success) {
        await this.prisma.paymentEvent.update({
          where: { id: event.id },
          data: { deliveredAt: new Date() },
        });
        return;
      }

      if (attemptNumber >= this.maxAttempts) {
        this.logger.error(`Payment event ${event.eventId} exhausted delivery attempts`);
        return;
      }
      const delay = 1000 * (2 ** (attemptNumber - 1));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          resolve();
        }, delay);
        this.timers.add(timer);
      });
      attemptNumber += 1;
    }
  }
}
