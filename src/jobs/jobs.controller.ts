import { BadRequestException, Body, Controller, Get, Headers, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { PartyRole } from '@prisma/client';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { PrismaService } from '../common/prisma.service';
import { MpesaService } from '../payments/mpesa.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PartyRolesGuard } from '../auth/party-roles.guard';
import { RequirePartyRoles } from '../auth/party-roles.decorator';
import { Prisma } from '@prisma/client';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

@ApiTags('Jobs')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@UseGuards(JwtAuthGuard)
@Controller('jobs')
export class JobsController {
  constructor(private prisma: PrismaService, private mpesa: MpesaService) {}

  @Post()
  @UseGuards(PartyRolesGuard)
  @RequirePartyRoles(PartyRole.DRIVER)
  @ApiOperation({ summary: 'Create a job and prompt the farmer to pay by M-Pesa' })
  @ApiForbiddenResponse({ description: 'Only an active driver can create jobs.' })
  @ApiNotFoundResponse({ description: 'The driver, farmer, tractor or assignment was not found.' })
  async create(
    @Body() body: { driverId: string; tractorId: string; farmerPhone: string; acres: number; idempotencyKey?: string },
    @Headers('x-payassure-idempotency-key') headerIdempotencyKey: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    if (request.user.partyId !== body.driverId) throw new NotFoundException('Driver not found');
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
    const idempotencyKey = headerIdempotencyKey || body.idempotencyKey || null;
    if (idempotencyKey) {
      const existing = await this.prisma.job.findUnique({
        where: { idempotencyKey },
        include: { payments: true },
      });
      if (existing) {
        if (
          existing.driverId !== body.driverId ||
          existing.tractorId !== body.tractorId ||
          existing.farmerId !== farmer.id ||
          existing.acres !== body.acres ||
          existing.totalAmount !== totalAmount
        ) {
          throw new BadRequestException('Idempotency key conflicts with existing job');
        }
        return {
          jobId: existing.id,
          total: existing.totalAmount,
          status: existing.status,
          duplicate: true,
        };
      }
    }

    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const createdJob = await tx.job.create({
          data: {
            driverId: body.driverId,
            tractorId: body.tractorId,
            farmerId: farmer.id,
            acres: body.acres,
            totalAmount,
            idempotencyKey,
          },
        });
        const createdPayment = await tx.payment.create({
          data: {
            jobId: createdJob.id,
            requestId: `job:${createdJob.id}`,
            amount: totalAmount,
            expectedAmount: totalAmount,
            idempotencyKey: `payment:${createdJob.id}`,
            status: 'PENDING',
          },
        });
        return { job: createdJob, payment: createdPayment };
      });
    } catch (error) {
      if (idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.job.findUnique({ where: { idempotencyKey }, include: { payments: true } });
        if (existing) {
          return { jobId: existing.id, total: existing.totalAmount, status: existing.status, duplicate: true };
        }
      }
      throw error;
    }
    const { job, payment } = created;
    const requestId = `job:${job.id}`;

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
  @UseGuards(PartyRolesGuard)
  @RequirePartyRoles(PartyRole.SACCO, PartyRole.TRACTOR_OWNER, PartyRole.DRIVER)
  @ApiOperation({ summary: 'Get job status and split lines' })
  @ApiForbiddenResponse({ description: 'This account role cannot view jobs.' })
  @ApiNotFoundResponse({ description: 'The job was not found or does not belong to this Party.' })
  async get(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    const job = await this.prisma.job.findUnique({
      where: { id },
      include: { farmer: true, tractor: true, payments: { include: { splits: true } } },
    });
    if (!job) throw new NotFoundException('Job not found');
    const user = request.user;
    const canView = user.partyRole === 'DRIVER'
      ? job.driverId === user.partyId
      : user.partyRole === 'TRACTOR_OWNER'
        ? job.tractor.ownerPartyId === user.partyId
        : job.farmer.saccoId === user.partyId;
    if (!canView) throw new NotFoundException('Job not found');
    return job;
  }

  @Get('driver/:driverId')
  @UseGuards(PartyRolesGuard)
  @RequirePartyRoles(PartyRole.DRIVER)
  @ApiOperation({ summary: 'List a driver jobs for a given day' })
  @ApiQuery({ name: 'date', required: false, example: '2026-12-28', description: 'UTC calendar date in YYYY-MM-DD format.' })
  @ApiForbiddenResponse({ description: 'Only a driver can list driver jobs.' })
  @ApiNotFoundResponse({ description: 'The driver was not found or is not the authenticated driver.' })
  async listDriverJobs(
    @Param('driverId') driverId: string,
    @Query('date') date: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    if (request.user.partyId !== driverId) throw new NotFoundException('Driver not found');
    const day = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    if (Number.isNaN(day.getTime())) throw new BadRequestException('Invalid date');
    const nextDay = new Date(day);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return this.prisma.job.findMany({ where: { driverId, createdAt: { gte: day, lt: nextDay } }, include: { payments: { include: { splits: true } } }, orderBy: { createdAt: 'desc' } });
  }
}
