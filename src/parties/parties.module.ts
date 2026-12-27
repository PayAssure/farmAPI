import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../common/prisma.service';
import { PartiesController } from './parties.controller';

@Module({ imports: [AuthModule], controllers: [PartiesController], providers: [PrismaService] })
export class PartiesModule {}
