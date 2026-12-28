import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { JobStatus, PartyRole } from '@prisma/client';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { PartyRolesGuard } from '../auth/party-roles.guard';
import { RequirePartyRoles } from '../auth/party-roles.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FarmReadService } from './farm-read.service';
import { FarmerResponseDto, FarmJobResponseDto, SaccoDashboardResponseDto, SaccoOwnerResponseDto } from './farm-response.dto';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

@ApiTags('Saccos')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@ApiForbiddenResponse({ description: 'Only the SACCO linked to this resource can access it.' })
@ApiNotFoundResponse({ description: 'The SACCO does not exist or is not the authenticated SACCO.' })
@UseGuards(JwtAuthGuard, PartyRolesGuard)
@RequirePartyRoles(PartyRole.SACCO)
@Controller('saccos')
export class SaccosController {
  constructor(private readonly farmRead: FarmReadService) {}

  @Get(':saccoId/farmers')
  @ApiOperation({ summary: 'List active farmers linked to this SACCO' })
  @ApiOkResponse({ type: [FarmerResponseDto] })
  @ApiQuery({ name: 'search', required: false, example: 'Mary' })
  farmers(
    @Param('saccoId') saccoId: string,
    @Query('search') search: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.saccoFarmers(saccoId, request.user, search);
  }

  @Get(':saccoId/owners')
  @ApiOperation({ summary: 'List tractor owners linked to this SACCO' })
  @ApiOkResponse({ type: [SaccoOwnerResponseDto] })
  owners(@Param('saccoId') saccoId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.saccoOwners(saccoId, request.user);
  }

  @Get(':saccoId/jobs')
  @ApiOperation({ summary: 'List jobs for farmers linked to this SACCO' })
  @ApiOkResponse({ type: [FarmJobResponseDto] })
  @ApiQuery({ name: 'date', required: false, example: '2026-12-28', description: 'UTC calendar date in YYYY-MM-DD format.' })
  @ApiQuery({ name: 'status', required: false, enum: JobStatus })
  jobs(
    @Param('saccoId') saccoId: string,
    @Query('date') date: string | undefined,
    @Query('status') status: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.saccoJobs(saccoId, request.user, { date, status });
  }

  @Get(':saccoId/dashboard')
  @ApiOperation({ summary: 'Get database-backed SACCO dashboard totals for the current UTC month' })
  @ApiOkResponse({ type: SaccoDashboardResponseDto })
  dashboard(@Param('saccoId') saccoId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.saccoDashboard(saccoId, request.user);
  }
}
