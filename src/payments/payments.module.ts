import { Module } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from './mpesa.service';
import { PaymentsController } from './payments.controller';

@Module({
  controllers: [PaymentsController],
  providers: [PrismaService, MpesaService],
  exports: [MpesaService],
})
export class PaymentsModule {}
