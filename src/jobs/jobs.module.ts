import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from '../payments/mpesa.service';
import { JobsController } from './jobs.controller';

@Module({ imports: [AuthModule], controllers: [JobsController], providers: [PrismaService, MpesaService] })
export class JobsModule {}
