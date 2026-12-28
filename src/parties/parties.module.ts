import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../common/prisma.service';
import { DriversController } from './drivers.controller';
import { FarmReadService } from './farm-read.service';
import { OwnersController } from './owners.controller';
import { PartiesController } from './parties.controller';
import { SaccosController } from './saccos.controller';

@Module({
  imports: [AuthModule],
  controllers: [PartiesController, SaccosController, OwnersController, DriversController],
  providers: [PrismaService, FarmReadService],
})
export class PartiesModule {}
