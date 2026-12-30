import { BadRequestException, Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { PrismaService } from '../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AccountRolesGuard, RequireAccountRoles } from '../auth/account-roles.guard';
import { UserRole } from '@prisma/client';
import { normalizeKenyanPhone } from '../common/phone';

@ApiTags('Admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@UseGuards(JwtAuthGuard)
@Controller('admin')
export class AdminController {
  constructor(private prisma: PrismaService) {}

  @Get('rate-card/:serviceType')
  @ApiOperation({ summary: 'View the active rate card' })
  getRateCard(@Param('serviceType') serviceType: string) {
    return this.prisma.rateCard.findFirst({ where: { serviceType, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
  }

  @Patch('rate-card/:serviceType')
  @UseGuards(AccountRolesGuard)
  @RequireAccountRoles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Update a rate card as a dated replacement' })
  async updateRateCard(@Param('serviceType') serviceType: string, @Body() body: { pricePerAcre: number; tractorOwnerPerAcre: number; driverPerAcre: number; saccoPerAcre: number; aggregatorPerAcre: number; platformPerAcre: number }) {
    const values = [body.tractorOwnerPerAcre, body.driverPerAcre, body.saccoPerAcre, body.aggregatorPerAcre, body.platformPerAcre];
    if (!values.every(Number.isInteger) || values.reduce((sum, value) => sum + value, 0) !== body.pricePerAcre) throw new BadRequestException('Rate card parts must add up exactly to price per acre');
    await this.prisma.rateCard.updateMany({ where: { serviceType, effectiveTo: null }, data: { effectiveTo: new Date() } });
    return this.prisma.rateCard.create({ data: { serviceType, ...body } });
  }

  @Patch('fixed-parties/:id')
  @UseGuards(AccountRolesGuard)
  @RequireAccountRoles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Update aggregator or PayAssure fixed-party settings' })
  updateFixedParty(@Param('id') id: string, @Body() body: { name: string; phone: string; mpesaPayoutNumber: string }) {
    if (!['aggregator', 'platform'].includes(id)) throw new BadRequestException('Unknown fixed party');
    return this.prisma.fixedPartySetting.update({
      where: { id },
      data: {
        name: body.name,
        phone: normalizeKenyanPhone(body.phone),
        mpesaPayoutNumber: normalizeKenyanPhone(body.mpesaPayoutNumber, 'Payout number'),
      },
    });
  }

  @Get('jobs')
  @UseGuards(AccountRolesGuard)
  @RequireAccountRoles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'List jobs and their split lines with filters' })
  listJobs(@Query('status') status?: string) {
    return this.prisma.job.findMany({ where: status ? { status: status as any } : undefined, include: { payments: { include: { splits: true } } }, orderBy: { createdAt: 'desc' } });
  }

  @Get('reconciliation')
  @UseGuards(AccountRolesGuard)
  @RequireAccountRoles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Reconcile M-Pesa receipts, NCBA deposits and payouts' })
  async reconciliation() {
    const payments = await this.prisma.payment.findMany({ include: { job: true, splits: { include: { payout: true } } } });
    const successfulPayments = payments.filter((payment) => payment.status === 'SUCCESS');
    const payoutTotal = successfulPayments.flatMap((payment) => payment.splits).filter((split) => split.payoutStatus === 'SUCCESSFUL' || split.payoutStatus === 'SUBMITTED').reduce((sum, split) => sum + split.amount, 0);
    const successfulPayoutAmount = successfulPayments.flatMap((payment) => payment.splits).filter((split) => split.payoutStatus === 'SUCCESSFUL').reduce((sum, split) => sum + split.amount, 0);
    const submittedPayoutAmount = successfulPayments.flatMap((payment) => payment.splits).filter((split) => split.payoutStatus === 'SUBMITTED').reduce((sum, split) => sum + split.amount, 0);
    const successfulWithoutAllocations = successfulPayments.filter((payment) => payment.splits.length === 0).length;
    const collectedAmount = successfulPayments.reduce((sum, payment) => sum + payment.amount, 0);
    const allocatedAmount = successfulPayments.flatMap((payment) => payment.splits).reduce((sum, split) => sum + split.amount, 0);
    const allocationMismatch = collectedAmount - allocatedAmount;

    const payoutStatusCounts = await this.prisma.payout.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const openDiscrepancies = await this.prisma.reconciliationDiscrepancy.findMany({
      where: { status: 'OPEN' },
      orderBy: { detectedAt: 'desc' },
      take: 100,
    });

    return {
      mpesaReceipts: successfulPayments.length,
      mpesaAmount: collectedAmount,
      ncbaDeposits: successfulPayments.length,
      ncbaAmount: collectedAmount,
      allocations: allocatedAmount,
      allocationMismatch,
      successfulPayoutAmount,
      submittedPayoutAmount,
      payouts: payoutTotal,
      payoutStatusCounts: payoutStatusCounts.reduce<Record<string, number>>((counts, row) => {
        counts[row.status] = row._count._all;
        return counts;
      }, {}),
      successfulWithoutAllocations,
      openDiscrepancies,
    };
  }
}
