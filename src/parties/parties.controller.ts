import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import * as crypto from 'crypto';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { PrismaService } from '../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { normalizeKenyanPhone } from '../common/phone';
import { FarmReadService } from './farm-read.service';

@ApiTags('Parties')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@UseGuards(JwtAuthGuard)
@Controller('parties')
export class PartiesController {
  constructor(private prisma: PrismaService, private readonly farmRead: FarmReadService) {}

  @Post('owners')
  @ApiOperation({ summary: 'Register a tractor owner as pending' })
  registerOwner(@Body() body: { name: string; phone: string; mpesaPayoutNumber: string }) {
    return this.prisma.party.create({ data: { role: 'TRACTOR_OWNER', name: body.name, phone: normalizeKenyanPhone(body.phone), mpesaPayoutNumber: normalizeKenyanPhone(body.mpesaPayoutNumber, 'Payout number'), status: 'PENDING', approvalStatus: 'PENDING' } });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a party profile' })
  get(@Param('id') id: string) { return this.prisma.party.findUnique({ where: { id } }); }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a party profile' })
  update(@Param('id') id: string, @Body() body: { name?: string; phone?: string }) {
    const data = { ...body, ...(body.phone !== undefined ? { phone: normalizeKenyanPhone(body.phone) } : {}) };
    return this.prisma.party.update({ where: { id }, data });
  }

  @Post(':id/payout-change')
  @ApiOperation({ summary: 'Request a verified payout detail change' })
  async requestPayoutChange(@Param('id') id: string, @Body() body: { mpesaPayoutNumber: string }) {
    const party = await this.prisma.party.findUnique({ where: { id } });
    if (!party) throw new BadRequestException('Party not found');
    const payoutNumber = normalizeKenyanPhone(body.mpesaPayoutNumber, 'Payout number');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const request = await this.prisma.payoutDetailChangeRequest.create({ data: { partyId: id, oldDetails: { mpesaPayoutNumber: party.mpesaPayoutNumber }, newDetails: { mpesaPayoutNumber: payoutNumber }, verificationCodeHash: crypto.createHash('sha256').update(code).digest('hex'), expiresAt } });
    return { requestId: request.id, status: 'PENDING', expiresAt };
  }

  @Post(':id/payout-change/confirm')
  @ApiOperation({ summary: 'Confirm a payout detail change with an SMS code' })
  async confirmPayoutChange(@Param('id') id: string, @Body() body: { requestId: string; code: string }) {
    const request = await this.prisma.payoutDetailChangeRequest.findUnique({ where: { id: body.requestId } });
    if (!request || request.partyId !== id || request.status !== 'PENDING' || request.expiresAt < new Date()) throw new BadRequestException('Invalid or expired change request');
    const hash = crypto.createHash('sha256').update(body.code).digest('hex');
    if (hash !== request.verificationCodeHash) throw new BadRequestException('Invalid verification code');
    const newDetails = request.newDetails as { mpesaPayoutNumber: string };
    await this.prisma.$transaction(async (tx) => {
      await tx.party.update({ where: { id }, data: { mpesaPayoutNumber: newDetails.mpesaPayoutNumber } });
      await tx.user.updateMany({
        where: { partyId: id },
        data: { payoutNumber: newDetails.mpesaPayoutNumber },
      });
    });
    return this.prisma.payoutDetailChangeRequest.update({ where: { id: request.id }, data: { status: 'VERIFIED', verifiedAt: new Date() } });
  }

  @Post(':id/approval')
  @ApiOperation({ summary: 'Approve or reject a tractor owner' })
  approveOwner(
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVED' | 'REJECTED' },
    @Req() request: Request & { user: AuthenticatedParty },
  ) {
    return this.farmRead.setSaccoOwnerApproval(request.user.partyId ?? '', id, request.user, body.decision);
  }

  @Post(':id/tractors')
  @ApiOperation({ summary: 'Register a tractor for an owner' })
  registerTractor(@Param('id') id: string, @Body() body: { registration: string; label?: string }) {
    return this.prisma.tractor.create({ data: { registration: body.registration, label: body.label, ownerPartyId: id } });
  }

  @Post(':id/drivers')
  @ApiOperation({ summary: 'Register a driver for an owner' })
  registerDriver(@Param('id') id: string, @Body() body: { name: string; phone: string; mpesaPayoutNumber: string }) {
    return this.prisma.party.create({ data: { role: 'DRIVER', name: body.name, phone: normalizeKenyanPhone(body.phone), mpesaPayoutNumber: normalizeKenyanPhone(body.mpesaPayoutNumber, 'Payout number'), saccoId: id, status: 'ACTIVE', approvalStatus: 'APPROVED' } });
  }

  @Post('tractors/:tractorId/assignments')
  @ApiOperation({ summary: 'Assign a driver to a tractor' })
  assignDriver(@Param('tractorId') tractorId: string, @Body() body: { driverId: string; ownerId: string }) {
    return this.prisma.driverAssignment.create({ data: { tractorId, driverId: body.driverId, ownerId: body.ownerId, activeFrom: new Date() } });
  }

  @Delete('assignments/:id')
  @ApiOperation({ summary: 'Unassign a driver from a tractor' })
  unassignDriver(@Param('id') id: string) {
    return this.prisma.driverAssignment.update({ where: { id }, data: { activeTo: new Date() } });
  }

  @Post('farmers')
  @ApiOperation({ summary: 'Register a farmer and link a sacco' })
  registerFarmer(
    @Body() body: { name: string; phone: string; saccoId: string },
    @Req() request: Request & { user: AuthenticatedParty },
  ) {
    return this.farmRead.createSaccoFarmer(body.saccoId, request.user, body);
  }
}
