import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../common/prisma.service';
import { AdminController } from './admin.controller';
import { AccountRolesGuard } from '../auth/account-roles.guard';

@Module({ imports: [AuthModule], controllers: [AdminController], providers: [PrismaService, AccountRolesGuard] })
export class AdminModule {}
