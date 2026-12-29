import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PaymentStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';
import { PaymentEventDispatcherService } from './payment-event-dispatcher.service';

@Injectable()
export class PaymentReconciliationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentReconciliationService.name);
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mpesa: MpesaService,
    private readonly paymentEvents?: PaymentEventDispatcherService,
  ) {}

  onModuleInit() {
    void this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), 15_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async reconcile() {
    if (this.processing) return;
    this.processing = true;
    try {
      const payments = await this.prisma.payment.findMany({
        where: {
          status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
          expiresAt: { lt: new Date() },
          checkoutRequestId: { not: null },
        },
        take: 20,
      });
      for (const payment of payments) {
        try {
          await this.prisma.payment.update({
            where: { id: payment.id },
            data: { status: PaymentStatus.PROCESSING, statusMessage: 'Confirming payment outcome.' },
          });
          const result = await this.mpesa.stkPushQuery(payment.checkoutRequestId as string);
          const resultCode = Number(result.ResultCode);
          if (resultCode === 0) {
            await this.prisma.payment.update({
              where: { id: payment.id },
              data: {
                status: PaymentStatus.PROCESSING,
                failureReason: null,
                statusMessage: 'Daraja reported success; waiting for the callback receipt.',
                resultCode,
              },
            });
          } else if (resultCode === 1032) {
            await this.markTerminal(payment.id, PaymentStatus.CANCELLED, 'CUSTOMER_CANCELLED', 'Payment cancelled by the customer.', resultCode);
          } else if (resultCode === 1037) {
            await this.markTerminal(payment.id, PaymentStatus.TIMEOUT, 'PROMPT_TIMEOUT', 'The payment prompt timed out.', resultCode);
          } else {
            await this.markTerminal(payment.id, PaymentStatus.FAILED, 'DARAJA_ERROR', String(result.ResultDesc || 'The payment failed.'), resultCode);
          }
        } catch (error) {
          this.logger.error(`Payment reconciliation failed for ${payment.id}`, error instanceof Error ? error.stack : String(error));
          await this.prisma.payment.update({
            where: { id: payment.id },
            data: { status: PaymentStatus.PROCESSING, statusMessage: 'Payment outcome is awaiting confirmation.' },
          });
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async markTerminal(id: string, status: PaymentStatus, failureReason: string, message: string, resultCode: number) {
    await this.prisma.payment.update({
      where: { id },
      data: { status, failureReason, statusMessage: message, resultCode, completedAt: new Date() },
    });
    if (!this.paymentEvents) return;
    if (status === PaymentStatus.CANCELLED) {
      await this.paymentEvents.emit({
        paymentId: id,
        eventType: 'payment.cancelled',
        status: 'CANCELLED',
        message,
        failureStage: 'payment',
        failureReason,
      });
    } else if (status === PaymentStatus.TIMEOUT) {
      await this.paymentEvents.emit({
        paymentId: id,
        eventType: 'payment.timeout',
        status: 'TIMEOUT',
        message,
        failureStage: 'payment',
        failureReason,
      });
    } else {
      await this.paymentEvents.emit({
        paymentId: id,
        eventType: 'payment.failed',
        status: 'FAILED',
        message,
        failureStage: 'payment',
        failureReason,
      });
    }
  }
}
