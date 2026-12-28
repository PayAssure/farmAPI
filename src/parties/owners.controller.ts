import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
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
@ApiForbiddenResponse({ description: 'Only the tractor owner linked to this resource can access it.' })
@ApiNotFoundResponse({ description: 'The owner does not exist or is not the authenticated owner.' })
@UseGuards(JwtAuthGuard, PartyRolesGuard)
@RequirePartyRoles(PartyRole.TRACTOR_OWNER)
@Controller('owners')
export class OwnersController {
  constructor(private readonly farmRead: FarmReadService) {}

  @Get(':ownerId/tractors')
  @ApiOperation({ summary: 'List tractors owned by this tractor owner' })
  @ApiOkResponse({ type: [TractorResponseDto] })
  tractors(@Param('ownerId') ownerId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.ownerTractors(ownerId, request.user);
  }

  @Get(':ownerId/drivers')
  @ApiOperation({ summary: 'List drivers with active assignments for this owner' })
  @ApiOkResponse({ type: [OwnerDriverResponseDto] })
  drivers(@Param('ownerId') ownerId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.ownerDrivers(ownerId, request.user);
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
