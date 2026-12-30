import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { PrismaService } from '../common/prisma.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailService } from './email.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PartyRolesGuard } from './party-roles.guard';
import { AccountRolesGuard } from './account-roles.guard';
import { JwtStrategy } from './jwt.strategy';

@Module({
  imports: [
    PassportModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'payassure-farm-dev-secret',
      signOptions: { expiresIn: '10m' },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, EmailService, PrismaService, JwtAuthGuard, JwtStrategy, PartyRolesGuard, AccountRolesGuard],
  exports: [JwtAuthGuard, PartyRolesGuard, AccountRolesGuard, EmailService],
})
export class AuthModule {}
