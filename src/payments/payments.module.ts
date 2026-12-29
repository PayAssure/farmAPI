import { Module } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';
import { PaymentsController } from './payments.controller';
import { PaymentOrchestrationService } from './payment-orchestration.service';
import { PayoutWorkerService } from './payout-worker.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentEventDispatcherService } from './payment-event-dispatcher.service';

@Module({
  controllers: [PaymentsController],
  providers: [PrismaService, MpesaService, PaymentEventDispatcherService, PaymentOrchestrationService, PayoutWorkerService, PaymentReconciliationService],
  exports: [MpesaService, PaymentEventDispatcherService],
})
export class PaymentsModule {}
