import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaService } from './common/prisma.service';
import { AuthModule } from './auth/auth.module';
import { JobsModule } from './jobs/jobs.module';
import { PartiesModule } from './parties/parties.module';
import { PaymentsModule } from './payments/payments.module';
import { AdminModule } from './admin/admin.module';

@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_SECRET || 'payassure-farm-dev-secret', signOptions: { expiresIn: '1h' } }),
    AuthModule,
    JobsModule,
    PartiesModule,
    PaymentsModule,
    AdminModule,
  ],
  providers: [PrismaService],
})
export class AppModule {}
