import { Module } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';
import { PaymentsController } from './payments.controller';
import { PaymentOrchestrationService } from './payment-orchestration.service';
import { PayoutWorkerService } from './payout-worker.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';

@Module({
  controllers: [PaymentsController],
  providers: [PrismaService, MpesaService, PaymentOrchestrationService, PayoutWorkerService, PaymentReconciliationService],
  exports: [MpesaService],
})
export class PaymentsModule {}
