import { ApiProperty } from '@nestjs/swagger';
import { JobStatus } from '@prisma/client';

export class FarmerResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() saccoId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ type: 'string', nullable: true }) location!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) nationalId!: string | null;
  @ApiProperty() active!: boolean;
}

export class SaccoOwnerResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ type: 'string', nullable: true }) nationalId!: string | null;
  @ApiProperty() payoutNumber!: string;
  @ApiProperty({ type: 'string', nullable: true }) saccoId!: string | null;
  @ApiProperty({ enum: ['APPROVED', 'PENDING', 'REJECTED'] }) status!: string;
  @ApiProperty({ enum: ['ACTIVE', 'PENDING', 'SUSPENDED'] }) accountStatus!: string;
}

export class SaccoOwnerActionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['TRACTOR_OWNER'] }) role!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() mpesaPayoutNumber!: string;
  @ApiProperty({ type: 'string', nullable: true }) nationalIdNumber!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) licenceNumber!: string | null;
  @ApiProperty({ enum: ['PENDING', 'ACTIVE', 'SUSPENDED'] }) status!: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'REJECTED'] }) approvalStatus!: string;
  @ApiProperty({ type: 'string', nullable: true }) saccoId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) ownerPartyId!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

export class TractorResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() ownerId!: string;
  @ApiProperty() registrationPlate!: string;
  @ApiProperty({ type: 'string', nullable: true }) make!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) model!: string | null;
  @ApiProperty({ type: 'integer', nullable: true }) year!: number | null;
  @ApiProperty({ type: 'string', nullable: true }) nickname!: string | null;
  @ApiProperty() notes!: string;
  @ApiProperty() active!: boolean;
}

export class OwnerDriverResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() ownerId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ type: 'string', nullable: true }) email!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) nationalId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) licenceNumber!: string | null;
  @ApiProperty() payoutNumber!: string;
  @ApiProperty({ type: 'string', nullable: true }) tractorId!: string | null;
  @ApiProperty() active!: boolean;
  @ApiProperty() mustChangePassword!: boolean;
}

export class FarmJobSplitResponseDto {
  @ApiProperty() tractorOwner!: number;
  @ApiProperty() driver!: number;
  @ApiProperty() sacco!: number;
  @ApiProperty() aggregator!: number;
  @ApiProperty() payAssure!: number;
}

export class FarmJobResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() farmerId!: string;
  @ApiProperty() farmerName!: string;
  @ApiProperty() saccoId!: string;
  @ApiProperty() ownerId!: string;
  @ApiProperty() driverId!: string;
  @ApiProperty() tractorId!: string;
  @ApiProperty() acres!: number;
  @ApiProperty({ enum: JobStatus }) status!: JobStatus;
  @ApiProperty() total!: number;
  @ApiProperty() totalAmount!: number;
  @ApiProperty({ type: FarmJobSplitResponseDto }) split!: FarmJobSplitResponseDto;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
}

export class SaccoDashboardResponseDto {
  @ApiProperty() farmers!: number;
  @ApiProperty() approvedOwners!: number;
  @ApiProperty() pendingOwners!: number;
  @ApiProperty() jobsThisMonth!: number;
  @ApiProperty() earningsThisMonth!: number;
}

export class OwnerDashboardResponseDto {
  @ApiProperty() tractors!: number;
  @ApiProperty() drivers!: number;
  @ApiProperty() jobsThisMonth!: number;
  @ApiProperty() earningsThisMonth!: number;
}
