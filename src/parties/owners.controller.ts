import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JobStatus, PartyRole } from '@prisma/client';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PartyRolesGuard } from '../auth/party-roles.guard';
import { RequirePartyRoles } from '../auth/party-roles.decorator';
import { FarmReadService } from './farm-read.service';
import { FarmJobResponseDto, OwnerDashboardResponseDto, OwnerDriverResponseDto, TractorResponseDto } from './farm-response.dto';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

@ApiTags('Owners')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@ApiForbiddenResponse({ description: 'Only the tractor owner or a linked SACCO can access this resource.' })
@ApiNotFoundResponse({ description: 'The owner does not exist or is not linked to the authenticated party.' })
@UseGuards(JwtAuthGuard, PartyRolesGuard)
@RequirePartyRoles(PartyRole.TRACTOR_OWNER)
@Controller('owners')
export class OwnersController {
  constructor(private readonly farmRead: FarmReadService) {}

  @Get(':ownerId/tractors')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER, PartyRole.SACCO)
  @ApiOperation({ summary: 'List tractors owned by this tractor owner' })
  @ApiOkResponse({ type: [TractorResponseDto] })
  tractors(@Param('ownerId') ownerId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.ownerTractors(ownerId, request.user);
  }

  @Patch(':ownerId/tractors/:tractorId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Edit tractor details owned by this tractor owner' })
  @ApiOkResponse({ type: TractorResponseDto })
  updateTractor(
    @Param('ownerId') ownerId: string,
    @Param('tractorId') tractorId: string,
    @Body() body: {
      registration?: string;
      make?: string | null;
      model?: string | null;
      year?: number | null;
      label?: string | null;
      nickname?: string | null;
      notes?: string | null;
    },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.updateOwnerTractor(ownerId, tractorId, request.user, body);
  }

  @Patch(':ownerId/tractors/:tractorId/status')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Enable or disable a tractor owned by this tractor owner' })
  @ApiOkResponse({ type: TractorResponseDto })
  setTractorStatus(
    @Param('ownerId') ownerId: string,
    @Param('tractorId') tractorId: string,
    @Body() body: { status: 'ACTIVE' | 'SUSPENDED' },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.setOwnerTractorStatus(ownerId, tractorId, request.user, body.status);
  }

  @Delete(':ownerId/tractors/:tractorId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Permanently delete a tractor with no job history' })
  deleteTractor(
    @Param('ownerId') ownerId: string,
    @Param('tractorId') tractorId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.deleteOwnerTractor(ownerId, tractorId, request.user);
  }

  @Get(':ownerId/drivers')
  @ApiOperation({ summary: 'List drivers with active assignments for this owner' })
  @ApiOkResponse({ type: [OwnerDriverResponseDto] })
  drivers(@Param('ownerId') ownerId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.ownerDrivers(ownerId, request.user);
  }

  @Post(':ownerId/drivers')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Register a tractor driver for this owner without assigning a tractor yet' })
  @ApiOkResponse({ type: OwnerDriverResponseDto })
  registerDriver(
    @Param('ownerId') ownerId: string,
    @Body() body: {
      name: string;
      phone: string;
      email: string;
      mpesaPayoutNumber?: string;
      payoutNumber?: string;
      nationalId?: string | null;
      licenceNumber?: string | null;
    },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.registerOwnerDriver(ownerId, request.user, body);
  }

  @Post(':ownerId/drivers/:driverId/tractors/:tractorId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Assign an owned tractor to an owned driver' })
  assignDriverToTractor(
    @Param('ownerId') ownerId: string,
    @Param('driverId') driverId: string,
    @Param('tractorId') tractorId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.assignOwnerDriverToTractor(ownerId, driverId, tractorId, request.user);
  }

  @Delete(':ownerId/drivers/:driverId/tractors/:tractorId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Remove an owned tractor assignment from an owned driver' })
  removeDriverFromTractor(
    @Param('ownerId') ownerId: string,
    @Param('driverId') driverId: string,
    @Param('tractorId') tractorId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.removeOwnerDriverFromTractor(ownerId, driverId, tractorId, request.user);
  }

  @Patch(':ownerId/drivers/:driverId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Edit a tractor driver assigned to this owner' })
  @ApiOkResponse({ type: OwnerDriverResponseDto })
  updateDriver(
    @Param('ownerId') ownerId: string,
    @Param('driverId') driverId: string,
    @Body() body: {
      name?: string;
      phone?: string;
      nationalId?: string | null;
      licenceNumber?: string | null;
      mpesaPayoutNumber?: string;
      payoutNumber?: string;
    },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.updateOwnerDriver(ownerId, driverId, request.user, body);
  }

  @Patch(':ownerId/drivers/:driverId/status')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Enable or disable a tractor driver assigned to this owner' })
  @ApiOkResponse({ type: OwnerDriverResponseDto })
  setDriverStatus(
    @Param('ownerId') ownerId: string,
    @Param('driverId') driverId: string,
    @Body() body: { status: 'ACTIVE' | 'SUSPENDED' },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.setOwnerDriverStatus(ownerId, driverId, request.user, body.status);
  }

  @Delete(':ownerId/drivers/:driverId')
  @RequirePartyRoles(PartyRole.TRACTOR_OWNER)
  @ApiOperation({ summary: 'Permanently delete a driver with no job history' })
  deleteDriver(
    @Param('ownerId') ownerId: string,
    @Param('driverId') driverId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.deleteOwnerDriver(ownerId, driverId, request.user);
  }

  @Get(':ownerId/jobs')
  @ApiOperation({ summary: 'List jobs for this owner with optional filters' })
  @ApiOkResponse({ type: [FarmJobResponseDto] })
  @ApiQuery({ name: 'tractorId', required: false })
  @ApiQuery({ name: 'driverId', required: false })
  @ApiQuery({ name: 'date', required: false, example: '2026-12-28', description: 'UTC calendar date in YYYY-MM-DD format.' })
  @ApiQuery({ name: 'status', required: false, enum: JobStatus })
  jobs(
    @Param('ownerId') ownerId: string,
    @Query('tractorId') tractorId: string | undefined,
    @Query('driverId') driverId: string | undefined,
    @Query('date') date: string | undefined,
    @Query('status') status: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.ownerJobs(ownerId, request.user, { tractorId, driverId, date, status });
  }

  @Get(':ownerId/dashboard')
  @ApiOperation({ summary: 'Get database-backed owner dashboard totals for the current UTC month' })
  @ApiOkResponse({ type: OwnerDashboardResponseDto })
  dashboard(@Param('ownerId') ownerId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.ownerDashboard(ownerId, request.user);
  }
}
