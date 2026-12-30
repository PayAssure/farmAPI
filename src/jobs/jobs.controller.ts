import { BadRequestException, Body, Controller, Get, Headers, Logger, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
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
import { PaymentEventDispatcherService } from '../payments/payment-event-dispatcher.service';
import { normalizeKenyanPhone } from '../common/phone';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

@ApiTags('Jobs')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@UseGuards(JwtAuthGuard)
@Controller('jobs')
export class JobsController {
  private readonly logger = new Logger(JobsController.name);
  constructor(
    private prisma: PrismaService,
    private mpesa: MpesaService,
    private paymentEvents: PaymentEventDispatcherService,
  ) {}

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
    const driverId = body.driverId === request.user.sub ? request.user.partyId : body.driverId;
    if (!driverId || request.user.partyId !== driverId) throw new NotFoundException('Driver not found');
    if (!Number.isInteger(body.acres) || body.acres < 1) throw new BadRequestException('Acres must be a positive integer');
    const phone = normalizeKenyanPhone(body.farmerPhone, 'Farmer phone');
    const tractor = await this.prisma.tractor.findUnique({ where: { id: body.tractorId }, include: { ownerParty: true } });
    if (!tractor || tractor.status !== 'ACTIVE' || tractor.ownerParty.status !== 'ACTIVE' || tractor.ownerParty.approvalStatus !== 'APPROVED') {
      throw new BadRequestException('Tractor or owner is not approved');
    }
    const driver = await this.prisma.party.findFirst({
      where: { id: driverId, role: 'DRIVER' },
      select: { status: true, approvalStatus: true },
    });
    if (!driver || driver.status !== 'ACTIVE' || driver.approvalStatus !== 'APPROVED') {
      throw new BadRequestException('Driver is disabled');
    }
    const assignment = await this.prisma.driverAssignment.findFirst({ where: { driverId, tractorId: body.tractorId, activeTo: null } });
    if (!assignment) throw new BadRequestException('Driver is not assigned to tractor');
    const farmer = await this.prisma.farmer.findUnique({ where: { phone } });
    if (!farmer) throw new BadRequestException('Farmer is not registered');
    if (!farmer.active) throw new BadRequestException('Farmer is disabled');

    const rateCard = await this.prisma.rateCard.findFirst({ where: { serviceType: 'plowing', effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
    if (!rateCard) throw new BadRequestException('Plowing rate card is not configured');
    const sum = rateCard.tractorOwnerPerAcre + rateCard.driverPerAcre + rateCard.saccoPerAcre + rateCard.aggregatorPerAcre + rateCard.platformPerAcre;
    if (sum !== rateCard.pricePerAcre) throw new BadRequestException('Rate card split does not add up to price per acre');

    const totalAmount = rateCard.pricePerAcre * body.acres;
    if (!Number.isInteger(totalAmount) || totalAmount < 1) throw new BadRequestException('Amount must be a positive integer');
    const idempotencyKey = headerIdempotencyKey || body.idempotencyKey || null;
    if (idempotencyKey) {
      const existing = await this.prisma.job.findUnique({
        where: { idempotencyKey },
        include: { payments: true },
      });
      if (existing) {
        if (
          existing.driverId !== driverId ||
          existing.tractorId !== body.tractorId ||
          existing.farmerId !== farmer.id ||
          existing.acres !== body.acres ||
          existing.totalAmount !== totalAmount
        ) {
          throw new BadRequestException('Idempotency key conflicts with existing job');
        }
        return {
          jobId: existing.id,
          paymentId: existing.payments[0]?.id,
          status: existing.payments[0]?.status || 'INITIATING',
          total: existing.totalAmount,
          duplicate: true,
        };
      }
    }

    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const createdJob = await tx.job.create({
          data: {
            driverId,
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
            idempotencyKey: `payment:${idempotencyKey || createdJob.id}`,
            status: 'INITIATING',
            statusMessage: 'Initiating M-Pesa payment.',
            expiresAt: new Date(Date.now() + 5 * 60 * 1000),
          },
        });
        return { job: createdJob, payment: createdPayment };
      });
    } catch (error) {
      if (idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.job.findUnique({ where: { idempotencyKey }, include: { payments: true } });
        if (existing) {
          return { jobId: existing.id, paymentId: existing.payments[0]?.id, total: existing.totalAmount, status: existing.payments[0]?.status || 'INITIATING', duplicate: true };
        }
      }
      throw error;
    }
    const { job, payment } = created;
    const requestId = `job:${job.id}`;

    const [ownerUser, driverParty, driverUser, saccoParty, saccoUser] = await Promise.all([
      this.prisma.user.findUnique({ where: { partyId: tractor.ownerPartyId }, select: { payoutNumber: true } }),
      this.prisma.party.findUnique({ where: { id: driverId } }),
      this.prisma.user.findUnique({ where: { partyId: driverId }, select: { payoutNumber: true } }),
      this.prisma.party.findUnique({ where: { id: farmer.saccoId } }),
      this.prisma.user.findUnique({ where: { partyId: farmer.saccoId }, select: { payoutNumber: true } }),
    ]);
    const payoutParties = [
      {
        role: 'TRACTOR_OWNER',
        partyId: tractor.ownerPartyId,
        partyName: tractor.ownerParty.name,
        payoutNumber: ownerUser?.payoutNumber ?? tractor.ownerParty.mpesaPayoutNumber,
        amount: rateCard.tractorOwnerPerAcre * job.acres,
      },
      {
        role: 'DRIVER',
        partyId: driverId,
        partyName: driverParty?.name ?? null,
        payoutNumber: driverUser?.payoutNumber ?? driverParty?.mpesaPayoutNumber ?? null,
        amount: rateCard.driverPerAcre * job.acres,
      },
      {
        role: 'SACCO',
        partyId: farmer.saccoId,
        partyName: saccoParty?.name ?? null,
        payoutNumber: saccoUser?.payoutNumber ?? saccoParty?.mpesaPayoutNumber ?? null,
        amount: rateCard.saccoPerAcre * job.acres,
      },
      { role: 'AGGREGATOR', partyId: null, partyName: 'Aggregator', payoutNumber: process.env.AGGREGATOR_MPESA_NUMBER || null, amount: rateCard.aggregatorPerAcre * job.acres },
      { role: 'PLATFORM', partyId: null, partyName: 'PayAssure', payoutNumber: process.env.PAYASSURE_MPESA_NUMBER || null, amount: rateCard.platformPerAcre * job.acres },
    ];
    await this.prisma.jobPayoutLog.create({
      data: {
        jobId: job.id,
        paymentId: payment.id,
        eventType: 'JOB_PAYOUT_PLAN_CREATED',
        status: 'INITIATING',
        collectedAmount: totalAmount,
        allocatedAmount: payoutParties.reduce((sum, party) => sum + party.amount, 0),
        details: {
          jobId: job.id,
          paymentId: payment.id,
          acres: job.acres,
          collectedAmount: totalAmount,
          totalAmount,
          parties: payoutParties,
        } as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `JOB PAYOUT PLAN jobId=${job.id} paymentId=${payment.id} acres=${job.acres} ` +
      `collected=${totalAmount} allocated=${payoutParties.reduce((sum, party) => sum + party.amount, 0)} ` +
      JSON.stringify(payoutParties),
    );

    void this.startStkPush(job.id, payment.id, phone, totalAmount, requestId);
    return { jobId: job.id, paymentId: payment.id, total: totalAmount, status: 'INITIATING' };
  }

  private async startStkPush(jobId: string, paymentId: string, phone: string, amount: number, requestId: string) {
    try {
      const response = await this.mpesa.stkPush(phone, amount, jobId, requestId);
      const merchantRequestId = String(response.MerchantRequestID || '');
      const checkoutRequestId = String(response.CheckoutRequestID || '');
      if (!merchantRequestId || !checkoutRequestId) throw new Error('M-Pesa did not return request IDs');
      const responseCode = Number(response.ResponseCode);
      if (Number.isFinite(responseCode) && responseCode !== 0) {
        throw new Error(String(response.ResponseDescription || response.ErrorMessage || 'Daraja rejected the STK push'));
      }
      this.logger.log(
        `STK PUSH ACCEPTED jobId=${jobId} paymentId=${paymentId} amount=${amount} farmerPhone=${phone} ` +
        `merchantRequestId=${merchantRequestId} checkoutRequestId=${checkoutRequestId}`,
      );
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: {
          merchantRequestId,
          checkoutRequestId,
          status: 'PENDING',
          statusMessage: 'M-Pesa prompt sent. Enter your PIN on your phone.',
          resultCode: Number.isFinite(Number(response.ResponseCode)) ? Number(response.ResponseCode) : null,
        },
      });
      await this.paymentEvents.emit({
        paymentId,
        eventType: 'payment.prompt_sent',
        status: 'PROMPT_SENT',
        message: 'Waiting for the farmer to enter their PIN.',
      });
      await this.prisma.job.update({ where: { id: jobId }, data: { status: 'AWAITING_PAYMENT' } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'M-Pesa could not initiate the payment';
      this.logger.error(`STK PUSH FAILED jobId=${jobId} paymentId=${paymentId} amount=${amount} farmerPhone=${phone} error=${message}`);
      await this.prisma.job.update({ where: { id: jobId }, data: { status: 'FAILED' } });
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: {
          status: 'FAILED',
          failureReason: 'STK_REQUEST_FAILED',
          statusMessage: 'M-Pesa could not initiate the payment.',
          completedAt: new Date(),
        },
      });
      await this.paymentEvents.emit({
        paymentId,
        eventType: 'payment.failed',
        status: 'FAILED',
        message: 'M-Pesa rejected the payment prompt.',
        failureStage: 'prompt',
        failureReason: message,
      });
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
    const canonicalDriverId = driverId === request.user.sub ? request.user.partyId : driverId;
    if (!canonicalDriverId || request.user.partyId !== canonicalDriverId) throw new NotFoundException('Driver not found');
    const day = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    if (Number.isNaN(day.getTime())) throw new BadRequestException('Invalid date');
    const nextDay = new Date(day);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return this.prisma.job.findMany({ where: { driverId: canonicalDriverId, createdAt: { gte: day, lt: nextDay } }, include: { payments: { include: { splits: true } } }, orderBy: { createdAt: 'desc' } });
  }
}
