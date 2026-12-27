import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from '../payments/mpesa.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@ApiTags('Jobs')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@UseGuards(JwtAuthGuard)
@Controller('jobs')
export class JobsController {
  constructor(private prisma: PrismaService, private mpesa: MpesaService) {}

  @Post()
  @ApiOperation({ summary: 'Create a job and prompt the farmer to pay by M-Pesa' })
  async create(@Body() body: { driverId: string; tractorId: string; farmerPhone: string; acres: number }) {
    if (!Number.isInteger(body.acres) || body.acres < 1) throw new BadRequestException('Acres must be a positive integer');
    const tractor = await this.prisma.tractor.findUnique({ where: { id: body.tractorId }, include: { ownerParty: true } });
    if (!tractor || tractor.status !== 'ACTIVE' || tractor.ownerParty.status !== 'ACTIVE' || tractor.ownerParty.approvalStatus !== 'APPROVED') {
      throw new BadRequestException('Tractor or owner is not approved');
    }
    const assignment = await this.prisma.driverAssignment.findFirst({ where: { driverId: body.driverId, tractorId: body.tractorId, activeTo: null } });
    if (!assignment) throw new BadRequestException('Driver is not assigned to tractor');
    const farmer = await this.prisma.farmer.findUnique({ where: { phone: body.farmerPhone } });
    if (!farmer) throw new BadRequestException('Farmer is not registered');

    const rateCard = await this.prisma.rateCard.findFirst({ where: { serviceType: 'plowing', effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
    if (!rateCard) throw new BadRequestException('Plowing rate card is not configured');
    const sum = rateCard.tractorOwnerPerAcre + rateCard.driverPerAcre + rateCard.saccoPerAcre + rateCard.aggregatorPerAcre + rateCard.platformPerAcre;
    if (sum !== rateCard.pricePerAcre) throw new BadRequestException('Rate card split does not add up to price per acre');

    const totalAmount = rateCard.pricePerAcre * body.acres;
    const job = await this.prisma.job.create({ data: { driverId: body.driverId, tractorId: body.tractorId, farmerId: farmer.id, acres: body.acres, totalAmount } });
    const requestId = `job:${job.id}`;
    const payment = await this.prisma.payment.create({ data: { jobId: job.id, requestId, amount: totalAmount, idempotencyKey: `payment:${job.id}`, status: 'PENDING' } });

    try {
      const response = await this.mpesa.stkPush(farmer.phone, totalAmount, job.id, requestId);
      await this.prisma.payment.update({ where: { id: payment.id }, data: { merchantRequestId: String((response as any).MerchantRequestID || ''), checkoutRequestId: String((response as any).CheckoutRequestID || '') } });
      await this.prisma.job.update({ where: { id: job.id }, data: { status: 'AWAITING_PAYMENT' } });
      return { jobId: job.id, total: totalAmount, status: 'AWAITING_PAYMENT' };
    } catch (error) {
      await this.prisma.job.update({ where: { id: job.id }, data: { status: 'FAILED' } });
      await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      throw error;
    }
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get job status and split lines' })
  async get(@Param('id') id: string) {
    return this.prisma.job.findUnique({ where: { id }, include: { payments: { include: { splits: true } } } });
  }

  @Get('driver/:driverId')
  @ApiOperation({ summary: 'List a driver jobs for a given day' })
  async listDriverJobs(@Param('driverId') driverId: string, @Query('date') date: string) {
    const day = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    const nextDay = new Date(day);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return this.prisma.job.findMany({ where: { driverId, createdAt: { gte: day, lt: nextDay } }, include: { payments: { include: { splits: true } } }, orderBy: { createdAt: 'desc' } });
  }
}
