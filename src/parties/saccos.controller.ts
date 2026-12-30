import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JobStatus, PartyRole } from '@prisma/client';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { PartyRolesGuard } from '../auth/party-roles.guard';
import { RequirePartyRoles } from '../auth/party-roles.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FarmReadService } from './farm-read.service';
import { FarmerResponseDto, FarmJobResponseDto, SaccoDashboardResponseDto, SaccoOwnerActionResponseDto, SaccoOwnerResponseDto } from './farm-response.dto';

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
  @ApiQuery({ name: 'includeInactive', required: false, type: Boolean, description: 'Set true to include disabled farmers.' })
  farmers(
    @Param('saccoId') saccoId: string,
    @Query('search') search: string | undefined,
    @Query('includeInactive') includeInactive: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.saccoFarmers(saccoId, request.user, search, includeInactive === 'true');
  }

  @Post(':saccoId/farmers')
  @ApiOperation({ summary: 'Register a farmer linked to this SACCO' })
  @ApiConflictResponse({ description: 'The mobile number or national ID is already in use.' })
  createFarmer(
    @Param('saccoId') saccoId: string,
    @Body() body: { name: string; phone: string; location?: string | null; nationalId?: string | null },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.createSaccoFarmer(saccoId, request.user, body);
  }

  @Patch(':saccoId/farmers/:farmerId')
  @ApiOperation({ summary: 'Update a farmer linked to this SACCO' })
  @ApiConflictResponse({ description: 'The mobile number or national ID is already in use.' })
  updateFarmer(
    @Param('saccoId') saccoId: string,
    @Param('farmerId') farmerId: string,
    @Body() body: { name?: string; phone?: string; location?: string | null; nationalId?: string | null },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.updateSaccoFarmer(saccoId, farmerId, request.user, body);
  }

  @Patch(':saccoId/farmers/:farmerId/status')
  @ApiOperation({ summary: 'Enable or disable a farmer linked to this SACCO' })
  setFarmerActive(
    @Param('saccoId') saccoId: string,
    @Param('farmerId') farmerId: string,
    @Body() body: { active: boolean },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.setSaccoFarmerActive(saccoId, farmerId, request.user, body.active);
  }

  @Delete(':saccoId/farmers/:farmerId')
  @ApiOperation({ summary: 'Delete a farmer with no job history' })
  @ApiConflictResponse({ description: 'A farmer with job history cannot be deleted; disable the farmer instead.' })
  deleteFarmer(
    @Param('saccoId') saccoId: string,
    @Param('farmerId') farmerId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.deleteSaccoFarmer(saccoId, farmerId, request.user);
  }

  @Get(':saccoId/owners')
  @ApiOperation({ summary: 'List tractor owners linked to this SACCO' })
  @ApiOkResponse({ type: [SaccoOwnerResponseDto] })
  owners(@Param('saccoId') saccoId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.saccoOwners(saccoId, request.user);
  }

  @Patch(':saccoId/owners/:ownerId/approval')
  @ApiOperation({ summary: 'Approve or reject an owner linked to this SACCO' })
  @ApiOkResponse({ type: SaccoOwnerActionResponseDto })
  setOwnerApproval(
    @Param('saccoId') saccoId: string,
    @Param('ownerId') ownerId: string,
    @Body() body: { decision: 'APPROVED' | 'REJECTED' },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.setSaccoOwnerApproval(saccoId, ownerId, request.user, body.decision);
  }

  @Patch(':saccoId/owners/:ownerId/status')
  @ApiOperation({ summary: 'Enable or disable an owner linked to this SACCO' })
  @ApiOkResponse({ type: SaccoOwnerActionResponseDto })
  setOwnerStatus(
    @Param('saccoId') saccoId: string,
    @Param('ownerId') ownerId: string,
    @Body() body: { status: 'ACTIVE' | 'SUSPENDED' },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.setSaccoOwnerStatus(saccoId, ownerId, request.user, body.status);
  }

  @Delete(':saccoId/owners/:ownerId')
  @ApiOperation({ summary: 'Delete an owner with no associated resources or history' })
  @ApiConflictResponse({ description: 'Owner has associated resources or history; disable the owner instead.' })
  deleteOwner(
    @Param('saccoId') saccoId: string,
    @Param('ownerId') ownerId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.deleteSaccoOwner(saccoId, ownerId, request.user);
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
