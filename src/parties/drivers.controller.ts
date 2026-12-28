import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { PartyRole } from '@prisma/client';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from '../auth/auth-context';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PartyRolesGuard } from '../auth/party-roles.guard';
import { RequirePartyRoles } from '../auth/party-roles.decorator';
import { FarmReadService } from './farm-read.service';
import { FarmerResponseDto, TractorResponseDto } from './farm-response.dto';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

@ApiTags('Drivers')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required.' })
@ApiForbiddenResponse({ description: 'Only the driver linked to this resource can access it.' })
@ApiNotFoundResponse({ description: 'The driver does not exist or is not the authenticated driver.' })
@UseGuards(JwtAuthGuard, PartyRolesGuard)
@RequirePartyRoles(PartyRole.DRIVER)
@Controller('drivers')
export class DriversController {
  constructor(private readonly farmRead: FarmReadService) {}

  @Get(':driverId/farmers')
  @ApiOperation({ summary: 'List active farmers linked to the driver SACCO' })
  @ApiOkResponse({ type: [FarmerResponseDto] })
  @ApiQuery({ name: 'search', required: false, example: 'Mary' })
  farmers(
    @Param('driverId') driverId: string,
    @Query('search') search: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.farmRead.driverFarmers(driverId, request.user, search);
  }

  @Get(':driverId/tractors')
  @ApiOperation({ summary: 'List active tractors currently assigned to the driver' })
  @ApiOkResponse({ type: [TractorResponseDto] })
  tractors(@Param('driverId') driverId: string, @Req() request: AuthenticatedRequest) {
    return this.farmRead.driverTractors(driverId, request.user);
  }
}
