import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { JobStatus, PartyRole, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { EmailService } from '../auth/email.service';
import * as bcrypt from 'bcrypt';
import { randomInt, randomUUID } from 'crypto';
import { normalizeKenyanPhone } from '../common/phone';

export interface AuthenticatedParty {
  sub: string;
  partyId?: string | null;
  partyRole?: PartyRole | null;
}

interface JobFilters {
  date?: string;
  status?: string;
  tractorId?: string;
  driverId?: string;
}

const jobInclude = {
  farmer: true,
  tractor: true,
  payments: { include: { splits: true } },
} satisfies Prisma.JobInclude;

type FarmJob = Prisma.JobGetPayload<{ include: typeof jobInclude }>;

@Injectable()
export class FarmReadService {
  constructor(private readonly prisma: PrismaService, private readonly email: EmailService) {}

  async saccoFarmers(
    saccoId: string,
    user: AuthenticatedParty,
    search?: string,
    includeInactive = false,
  ) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const farmers = await this.prisma.farmer.findMany({
      where: {
        saccoId,
        ...(includeInactive ? {} : { active: true }),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
    });
    return farmers.map((farmer) => this.toFarmerResponse(farmer));
  }

  async createSaccoFarmer(
    saccoId: string,
    user: AuthenticatedParty,
    body: { name: string; phone: string; location?: string | null; nationalId?: string | null },
  ) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    if (typeof body.name !== 'string') throw new BadRequestException('Farmer name is required');
    const name = body.name.trim();
    if (!name) throw new BadRequestException('Farmer name is required');
    const phone = normalizeKenyanPhone(body.phone, 'Mobile number');
    await this.ensureFarmerPhoneAvailable(phone);
    await this.ensureFarmerNationalIdAvailable(body.nationalId);

    try {
      const farmer = await this.prisma.farmer.create({
        data: {
          name,
          phone,
          saccoId,
          location: body.location,
          nationalIdNumber: body.nationalId,
        },
      });
      return this.toFarmerResponse(farmer);
    } catch (error) {
      this.throwFarmerUniqueConflict(error);
    }
  }

  async updateSaccoFarmer(
    saccoId: string,
    farmerId: string,
    user: AuthenticatedParty,
    body: { name?: string; phone?: string; location?: string | null; nationalId?: string | null },
  ) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    await this.requireSaccoFarmer(saccoId, farmerId);
    const data: Prisma.FarmerUpdateInput = {};

    if (body.name !== undefined) {
      if (typeof body.name !== 'string') throw new BadRequestException('Farmer name is required');
      const name = body.name.trim();
      if (!name) throw new BadRequestException('Farmer name is required');
      data.name = name;
    }
    if (body.phone !== undefined) {
      const phone = normalizeKenyanPhone(body.phone, 'Mobile number');
      await this.ensureFarmerPhoneAvailable(phone, farmerId);
      data.phone = phone;
    }
    if (body.location !== undefined) data.location = body.location;
    if (body.nationalId !== undefined) {
      await this.ensureFarmerNationalIdAvailable(body.nationalId, farmerId);
      data.nationalIdNumber = body.nationalId;
    }

    if (Object.keys(data).length === 0) throw new BadRequestException('No farmer fields provided');
    try {
      const farmer = await this.prisma.farmer.update({ where: { id: farmerId }, data });
      return this.toFarmerResponse(farmer);
    } catch (error) {
      this.throwFarmerUniqueConflict(error);
    }
  }

  async setSaccoFarmerActive(
    saccoId: string,
    farmerId: string,
    user: AuthenticatedParty,
    active: boolean,
  ) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    await this.requireSaccoFarmer(saccoId, farmerId);
    if (typeof active !== 'boolean') throw new BadRequestException('Active must be true or false');
    const farmer = await this.prisma.farmer.update({ where: { id: farmerId }, data: { active } });
    return this.toFarmerResponse(farmer);
  }

  async deleteSaccoFarmer(saccoId: string, farmerId: string, user: AuthenticatedParty) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    await this.requireSaccoFarmer(saccoId, farmerId);
    const jobCount = await this.prisma.job.count({ where: { farmerId } });
    if (jobCount > 0) {
      throw new ConflictException('A farmer with job history cannot be deleted; disable the farmer instead');
    }
    try {
      await this.prisma.farmer.delete({ where: { id: farmerId } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ConflictException('A farmer with job history cannot be deleted; disable the farmer instead');
      }
      throw error;
    }
    return { deleted: true, id: farmerId };
  }

  async saccoOwners(saccoId: string, user: AuthenticatedParty) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const owners = await this.prisma.party.findMany({
      where: { saccoId, role: 'TRACTOR_OWNER' },
      orderBy: { name: 'asc' },
    });
    return owners.map((owner) => this.toSaccoOwnerResponse(owner));
  }

  async setSaccoOwnerApproval(
    saccoId: string,
    ownerId: string,
    user: AuthenticatedParty,
    decision: 'APPROVED' | 'REJECTED',
  ) {
    await this.requireSaccoOwner(saccoId, ownerId, user);
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      throw new BadRequestException('Decision must be APPROVED or REJECTED');
    }
    const updated = await this.prisma.party.update({
      where: { id: ownerId },
      data: {
        approvalStatus: decision,
        status: decision === 'APPROVED' ? 'ACTIVE' : 'SUSPENDED',
      },
    });
    return updated;
  }

  async setSaccoOwnerStatus(
    saccoId: string,
    ownerId: string,
    user: AuthenticatedParty,
    status: 'ACTIVE' | 'SUSPENDED',
  ) {
    const owner = await this.requireSaccoOwner(saccoId, ownerId, user);
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
      throw new BadRequestException('Status must be ACTIVE or SUSPENDED');
    }
    if (status === 'ACTIVE' && owner.approvalStatus !== 'APPROVED') {
      throw new BadRequestException('Only an approved owner can be enabled');
    }
    const updated = await this.prisma.party.update({ where: { id: ownerId }, data: { status } });
    return updated;
  }

  async deleteSaccoOwner(saccoId: string, ownerId: string, user: AuthenticatedParty) {
    await this.requireSaccoOwner(saccoId, ownerId, user);
    const [tractors, drivers, linkedParties, assignments, linkedUsers, splits, payoutChanges] = await Promise.all([
      this.prisma.tractor.count({ where: { ownerPartyId: ownerId } }),
      this.prisma.party.count({ where: { ownerPartyId: ownerId, role: 'DRIVER' } }),
      this.prisma.party.count({ where: { saccoId: ownerId } }),
      this.prisma.driverAssignment.count({ where: { ownerId } }),
      this.prisma.user.count({ where: { partyId: ownerId } }),
      this.prisma.split.count({ where: { partyId: ownerId } }),
      this.prisma.payoutDetailChangeRequest.count({ where: { partyId: ownerId } }),
    ]);
    if (tractors + drivers + linkedParties + assignments + linkedUsers + splits + payoutChanges > 0) {
      throw new ConflictException('Owner has associated resources or history and cannot be deleted; disable the owner instead');
    }
    try {
      await this.prisma.party.delete({ where: { id: ownerId } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ConflictException('Owner has associated resources or history and cannot be deleted; disable the owner instead');
      }
      throw error;
    }
    return { deleted: true, id: ownerId };
  }

  async saccoJobs(saccoId: string, user: AuthenticatedParty, filters: JobFilters) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const jobs = await this.prisma.job.findMany({
      where: {
        ...this.jobFilter(filters),
        farmer: { is: { saccoId } },
      },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map((job) => this.toFarmJobResponse(job));
  }

  async saccoDashboard(saccoId: string, user: AuthenticatedParty) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const month = this.currentUtcMonth();
    const [farmers, approvedOwners, pendingOwners, jobsThisMonth, earnings] = await Promise.all([
      this.prisma.farmer.count({ where: { saccoId, active: true } }),
      this.prisma.party.count({
        where: { saccoId, role: 'TRACTOR_OWNER', status: 'ACTIVE', approvalStatus: 'APPROVED' },
      }),
      this.prisma.party.count({
        where: { saccoId, role: 'TRACTOR_OWNER', approvalStatus: 'PENDING' },
      }),
      this.prisma.job.count({
        where: { createdAt: month, farmer: { is: { saccoId } } },
      }),
      this.prisma.split.aggregate({
        where: {
          partyId: saccoId,
          partyRole: 'SACCO',
          payment: {
            is: {
              status: 'SUCCESS',
              job: { is: { createdAt: month, farmer: { is: { saccoId } } } },
            },
          },
        },
        _sum: { amount: true },
      }),
    ]);
    return {
      farmers,
      approvedOwners,
      pendingOwners,
      jobsThisMonth,
      earningsThisMonth: earnings._sum.amount ?? 0,
    };
  }

  async ownerTractors(ownerId: string, user: AuthenticatedParty) {
    if (user.partyRole === 'TRACTOR_OWNER') {
      await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    } else if (user.partyRole === 'SACCO') {
      await this.requireLinkedSaccoOwner(ownerId, user);
    } else {
      throw new ForbiddenException('This account role is not allowed to access this resource');
    }
    const tractors = await this.prisma.tractor.findMany({
      where: { ownerPartyId: ownerId },
      orderBy: { registration: 'asc' },
    });
    return tractors.map((tractor) => this.toTractorResponse(tractor));
  }

  async updateOwnerTractor(
    ownerId: string,
    tractorId: string,
    user: AuthenticatedParty,
    body: {
      registration?: string;
      make?: string | null;
      model?: string | null;
      year?: number | null;
      label?: string | null;
      nickname?: string | null;
      notes?: string | null;
    },
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const tractor = await this.requireOwnerTractor(ownerId, tractorId);
    const data: Prisma.TractorUpdateInput = {};

    if (body.registration !== undefined) {
      const registration = body.registration.trim();
      if (!registration) throw new BadRequestException('Registration plate is required');
      const duplicate = await this.prisma.tractor.findUnique({ where: { registration } });
      if (duplicate && duplicate.id !== tractorId) throw new ConflictException('Registration plate is already in use');
      data.registration = registration;
    }
    if (body.make !== undefined) data.make = body.make;
    if (body.model !== undefined) data.model = body.model;
    if (body.year !== undefined) {
      if (body.year !== null && (!Number.isInteger(body.year) || body.year < 1900 || body.year > 2100)) {
        throw new BadRequestException('Year must be a whole number between 1900 and 2100');
      }
      data.year = body.year;
    }
    if (body.label !== undefined) data.label = body.label;
    if (body.nickname !== undefined) data.label = body.nickname;
    if (body.notes !== undefined) data.notes = body.notes;

    if (Object.keys(data).length === 0) throw new BadRequestException('No tractor fields provided');
    const updated = await this.prisma.tractor.update({
      where: { id: tractorId },
      data,
    });
    return this.toTractorResponse(updated);
  }

  async setOwnerTractorStatus(
    ownerId: string,
    tractorId: string,
    user: AuthenticatedParty,
    status: 'ACTIVE' | 'SUSPENDED',
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    await this.requireOwnerTractor(ownerId, tractorId);
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
      throw new BadRequestException('Status must be ACTIVE or SUSPENDED');
    }
    const updated = await this.prisma.tractor.update({
      where: { id: tractorId },
      data: { status },
    });
    return this.toTractorResponse(updated);
  }

  async deleteOwnerTractor(ownerId: string, tractorId: string, user: AuthenticatedParty) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    await this.requireOwnerTractor(ownerId, tractorId);
    const jobCount = await this.prisma.job.count({ where: { tractorId } });
    if (jobCount > 0) {
      throw new ConflictException('A tractor with job history cannot be deleted; disable it instead');
    }
    await this.prisma.$transaction([
      this.prisma.driverAssignment.deleteMany({ where: { tractorId } }),
      this.prisma.tractor.delete({ where: { id: tractorId } }),
    ]);
    return { deleted: true, id: tractorId };
  }

  async ownerDrivers(ownerId: string, user: AuthenticatedParty) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const drivers = await this.prisma.party.findMany({
      where: { ownerPartyId: ownerId, role: 'DRIVER' },
      include: { user: { select: { email: true, mustChangePassword: true } } },
      orderBy: { name: 'asc' },
    });
    const assignments = await this.prisma.driverAssignment.findMany({
      where: { ownerId, activeTo: null },
      include: { tractor: true },
      orderBy: { activeFrom: 'desc' },
    });
    const tractorByDriver = new Map(
      assignments.map((assignment) => [assignment.driverId, assignment.tractor]),
    );
    return drivers.map((driver) => ({
      id: driver.id,
      ownerId,
      name: driver.name,
      phone: driver.phone,
      email: driver.user?.email ?? null,
      nationalId: driver.nationalIdNumber,
      licenceNumber: driver.licenceNumber,
      payoutNumber: driver.mpesaPayoutNumber,
      tractorId: tractorByDriver.get(driver.id)?.id ?? null,
      active: driver.status === 'ACTIVE' && driver.approvalStatus === 'APPROVED',
      mustChangePassword: driver.user?.mustChangePassword ?? false,
    }));
  }

  async registerOwnerDriver(
    ownerId: string,
    user: AuthenticatedParty,
    body: {
      name: string;
      phone: string;
      email: string;
      mpesaPayoutNumber?: string;
      payoutNumber?: string;
      nationalId?: string | null;
      licenceNumber?: string | null;
    },
  ) {
    const owner = await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const name = body.name?.trim();
    const phone = normalizeKenyanPhone(body.phone, 'Driver phone');
    const email = body.email?.trim().toLowerCase();
    const payoutNumber = body.mpesaPayoutNumber ?? body.payoutNumber;
    if (!name) throw new BadRequestException('Driver name is required');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('A valid driver email is required');
    }
    if (!payoutNumber) throw new BadRequestException('Payout number is required');
    const normalizedPayoutNumber = normalizeKenyanPhone(payoutNumber, 'Payout number');
    if (body.nationalId) {
      const duplicate = await this.prisma.party.findFirst({ where: { nationalIdNumber: body.nationalId } });
      if (duplicate) throw new ConflictException('National ID is already in use');
    }
    if (body.licenceNumber) {
      const duplicate = await this.prisma.party.findFirst({ where: { licenceNumber: body.licenceNumber } });
      if (duplicate) throw new ConflictException('Licence number is already in use');
    }
    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) throw new ConflictException('A user account already exists for this email');

    const otp = String(randomInt(100000, 1000000));
    const passwordHash = await bcrypt.hash(otp, 10);
    const tokenHash = await bcrypt.hash(otp, 10);
    const username = `driver-${randomUUID().slice(0, 12)}`;
    const expiresAt = new Date(Date.now() + 10 * 60_000);

    const driver = await this.prisma.$transaction(async (tx) => {
      const createdParty = await tx.party.create({
        data: {
          role: 'DRIVER',
          name,
          phone,
          mpesaPayoutNumber: normalizedPayoutNumber,
          nationalIdNumber: body.nationalId ?? null,
          licenceNumber: body.licenceNumber ?? null,
          status: 'ACTIVE',
          approvalStatus: 'APPROVED',
          saccoId: owner.saccoId,
          ownerPartyId: ownerId,
        },
      });
      const createdUser = await tx.user.create({
        data: {
          username,
          email,
          passwordHash,
          partyId: createdParty.id,
          payoutNumber: normalizedPayoutNumber,
          mustChangePassword: true,
        },
      });
      await tx.passwordResetToken.create({
        data: { userId: createdUser.id, tokenHash, expiresAt },
      });
      return createdParty;
    });

    try {
      await this.email.sendFirstLoginOtp(email, otp);
    } catch (error) {
      const registeredUser = await this.prisma.user.findUnique({
        where: { email },
        select: { id: true },
      });
      await this.prisma.$transaction(async (tx) => {
        if (registeredUser) await tx.user.delete({ where: { id: registeredUser.id } });
        await tx.party.delete({ where: { id: driver.id } });
      });
      throw error;
    }

    return {
      id: driver.id,
      ownerId,
      name: driver.name,
      phone: driver.phone,
      email,
      nationalId: driver.nationalIdNumber,
      licenceNumber: driver.licenceNumber,
      payoutNumber: driver.mpesaPayoutNumber,
      tractorId: null,
      active: true,
      mustChangePassword: true,
    };
  }

  async assignOwnerDriverToTractor(
    ownerId: string,
    driverId: string,
    tractorId: string,
    user: AuthenticatedParty,
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    await this.requireOwnerDriver(ownerId, driverId);
    const tractor = await this.prisma.tractor.findFirst({
      where: { id: tractorId, ownerPartyId: ownerId },
    });
    if (!tractor) throw new NotFoundException('Tractor not found');
    const existing = await this.prisma.driverAssignment.findFirst({
      where: { ownerId, driverId, tractorId, activeTo: null },
    });
    if (existing) throw new ConflictException('Driver is already assigned to this tractor');
    const assignment = await this.prisma.driverAssignment.create({
      data: { ownerId, driverId, tractorId, activeFrom: new Date() },
    });
    return { assigned: true, id: assignment.id, ownerId, driverId, tractorId };
  }

  async removeOwnerDriverFromTractor(
    ownerId: string,
    driverId: string,
    tractorId: string,
    user: AuthenticatedParty,
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    await this.requireOwnerDriver(ownerId, driverId);
    const assignment = await this.prisma.driverAssignment.findFirst({
      where: { ownerId, driverId, tractorId, activeTo: null },
    });
    if (!assignment) throw new NotFoundException('Active tractor assignment not found');
    await this.prisma.driverAssignment.update({
      where: { id: assignment.id },
      data: { activeTo: new Date() },
    });
    return { removed: true, ownerId, driverId, tractorId };
  }

  async updateOwnerDriver(
    ownerId: string,
    driverId: string,
    user: AuthenticatedParty,
    body: {
      name?: string;
      phone?: string;
      nationalId?: string | null;
      licenceNumber?: string | null;
      mpesaPayoutNumber?: string;
      payoutNumber?: string;
    },
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const { driver, tractor } = await this.requireOwnerDriver(ownerId, driverId);
    const data: Prisma.PartyUpdateInput = {};
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) throw new BadRequestException('Driver name is required');
      data.name = name;
    }
    if (body.phone !== undefined) {
      data.phone = normalizeKenyanPhone(body.phone, 'Driver phone');
    }
    if (body.nationalId !== undefined) {
      if (body.nationalId) {
        const duplicate = await this.prisma.party.findFirst({
          where: { nationalIdNumber: body.nationalId, id: { not: driverId } },
        });
        if (duplicate) throw new ConflictException('National ID is already in use');
      }
      data.nationalIdNumber = body.nationalId;
    }
    if (body.licenceNumber !== undefined) {
      if (body.licenceNumber) {
        const duplicate = await this.prisma.party.findFirst({
          where: { licenceNumber: body.licenceNumber, id: { not: driverId } },
        });
        if (duplicate) throw new ConflictException('Licence number is already in use');
      }
      data.licenceNumber = body.licenceNumber;
    }
    const payoutNumber = body.mpesaPayoutNumber ?? body.payoutNumber;
    const normalizedPayoutNumber = payoutNumber !== undefined
      ? normalizeKenyanPhone(payoutNumber, 'Payout number')
      : undefined;
    if (payoutNumber !== undefined) {
      data.mpesaPayoutNumber = normalizedPayoutNumber;
    }
    if (Object.keys(data).length === 0) throw new BadRequestException('No driver fields provided');
    const updated = await this.prisma.$transaction(async (tx) => {
      const party = await tx.party.update({ where: { id: driverId }, data });
      if (payoutNumber !== undefined) {
        await tx.user.updateMany({
          where: { partyId: driverId },
          data: { payoutNumber: normalizedPayoutNumber },
        });
      }
      return party;
    });
    return {
      id: updated.id,
      ownerId,
      name: updated.name,
      phone: updated.phone,
      email: driver.user?.email ?? null,
      nationalId: updated.nationalIdNumber,
      licenceNumber: updated.licenceNumber,
      payoutNumber: updated.mpesaPayoutNumber,
      tractorId: tractor?.id ?? null,
      active: updated.status === 'ACTIVE' && updated.approvalStatus === 'APPROVED',
      mustChangePassword: driver.user?.mustChangePassword ?? false,
    };
  }

  async setOwnerDriverStatus(
    ownerId: string,
    driverId: string,
    user: AuthenticatedParty,
    status: 'ACTIVE' | 'SUSPENDED',
  ) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const { driver, tractor } = await this.requireOwnerDriver(ownerId, driverId);
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
      throw new BadRequestException('Status must be ACTIVE or SUSPENDED');
    }
    const updated = await this.prisma.party.update({
      where: { id: driverId },
      data: { status },
    });
    return {
      id: updated.id,
      ownerId,
      name: updated.name,
      phone: updated.phone,
      email: driver.user?.email ?? null,
      nationalId: updated.nationalIdNumber,
      licenceNumber: updated.licenceNumber,
      payoutNumber: updated.mpesaPayoutNumber,
      tractorId: tractor?.id ?? null,
      active: updated.status === 'ACTIVE' && updated.approvalStatus === 'APPROVED',
      mustChangePassword: driver.user?.mustChangePassword ?? false,
    };
  }

  async deleteOwnerDriver(ownerId: string, driverId: string, user: AuthenticatedParty) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    await this.requireOwnerDriver(ownerId, driverId);
    const jobCount = await this.prisma.job.count({ where: { driverId } });
    if (jobCount > 0) {
      throw new ConflictException('A driver with job history cannot be deleted; disable the driver instead');
    }
    await this.prisma.$transaction([
      this.prisma.driverAssignment.deleteMany({ where: { driverId, ownerId } }),
      this.prisma.party.delete({ where: { id: driverId } }),
    ]);
    return { deleted: true, id: driverId };
  }

  async ownerJobs(ownerId: string, user: AuthenticatedParty, filters: JobFilters) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const jobs = await this.prisma.job.findMany({
      where: {
        ...this.jobFilter(filters),
        tractor: {
          is: {
            ownerPartyId: ownerId,
            ...(filters.tractorId ? { id: filters.tractorId } : {}),
          },
        },
        ...(filters.driverId ? { driverId: filters.driverId } : {}),
      },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map((job) => this.toFarmJobResponse(job));
  }

  async ownerDashboard(ownerId: string, user: AuthenticatedParty) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const month = this.currentUtcMonth();
    const [tractors, assignments, jobsThisMonth, earnings] = await Promise.all([
      this.prisma.tractor.count({ where: { ownerPartyId: ownerId, status: 'ACTIVE' } }),
      this.prisma.driverAssignment.findMany({
        where: { ownerId, activeTo: null, driver: { is: { status: 'ACTIVE', approvalStatus: 'APPROVED' } } },
        select: { driverId: true },
      }),
      this.prisma.job.count({
        where: { createdAt: month, tractor: { is: { ownerPartyId: ownerId } } },
      }),
      this.prisma.split.aggregate({
        where: {
          partyId: ownerId,
          partyRole: 'TRACTOR_OWNER',
          payment: {
            is: {
              status: 'SUCCESS',
              job: { is: { createdAt: month, tractor: { is: { ownerPartyId: ownerId } } } },
            },
          },
        },
        _sum: { amount: true },
      }),
    ]);
    return {
      tractors,
      drivers: new Set(assignments.map((assignment) => assignment.driverId)).size,
      jobsThisMonth,
      earningsThisMonth: earnings._sum.amount ?? 0,
    };
  }

  async driverFarmers(driverId: string, user: AuthenticatedParty, search?: string) {
    const canonicalDriverId = this.canonicalPartyId(driverId, user);
    const driver = await this.requireActorParty(canonicalDriverId, 'DRIVER', user);
    if (!driver.saccoId) throw new NotFoundException('SACCO not found');
    const farmers = await this.prisma.farmer.findMany({
      where: {
        saccoId: driver.saccoId,
        active: true,
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
    });
    return farmers.map((farmer) => this.toFarmerResponse(farmer));
  }

  async driverTractors(driverId: string, user: AuthenticatedParty) {
    const canonicalDriverId = this.canonicalPartyId(driverId, user);
    await this.requireActorParty(canonicalDriverId, 'DRIVER', user);
    const assignments = await this.prisma.driverAssignment.findMany({
      where: { driverId: canonicalDriverId, activeTo: null, tractor: { is: { status: 'ACTIVE' } } },
      include: { tractor: true },
      orderBy: { activeFrom: 'desc' },
    });
    const tractors = new Map(assignments.map((assignment) => [assignment.tractor.id, assignment.tractor]));
    return [...tractors.values()].map((tractor) => this.toTractorResponse(tractor));
  }

  async driverJobs(driverId: string, user: AuthenticatedParty, date?: string) {
    const canonicalDriverId = this.canonicalPartyId(driverId, user);
    await this.requireActorParty(canonicalDriverId, 'DRIVER', user);
    const jobs = await this.prisma.job.findMany({
      where: { driverId: canonicalDriverId, ...(date ? { createdAt: this.dateRange(date) } : {}) },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map((job) => this.toFarmJobResponse(job));
  }

  private canonicalPartyId(id: string, user: AuthenticatedParty) {
    return id === user.sub ? user.partyId ?? id : id;
  }

  private async requireOwnerDriver(ownerId: string, driverId: string) {
    const driver = await this.prisma.party.findFirst({
      where: { id: driverId, role: 'DRIVER', ownerPartyId: ownerId },
      include: { user: { select: { email: true, mustChangePassword: true } } },
    });
    if (!driver) throw new NotFoundException('Driver not found');
    const assignment = await this.prisma.driverAssignment.findFirst({
      where: { ownerId, driverId, activeTo: null },
      include: { tractor: true },
    });
    return { driver, tractor: assignment?.tractor ?? null };
  }

  private async requireLinkedSaccoOwner(ownerId: string, user: AuthenticatedParty) {
    if (!user.partyId) throw new NotFoundException('Party not found');
    const sacco = await this.prisma.party.findFirst({
      where: { id: user.partyId, role: 'SACCO' },
    });
    if (!sacco) throw new NotFoundException('Party not found');
    const owner = await this.prisma.party.findFirst({
      where: { id: ownerId, role: 'TRACTOR_OWNER', saccoId: user.partyId },
    });
    if (!owner) throw new NotFoundException('Owner not found or not linked to this SACCO');
    return owner;
  }

  private async requireOwnerTractor(ownerId: string, tractorId: string) {
    const tractor = await this.prisma.tractor.findFirst({
      where: { id: tractorId, ownerPartyId: ownerId },
    });
    if (!tractor) throw new NotFoundException('Tractor not found');
    return tractor;
  }

  private async requireActorParty(id: string, role: PartyRole, user: AuthenticatedParty) {
    if (user.partyRole !== role) throw new ForbiddenException('This account role is not allowed to access this resource');
    if (user.partyId !== id) throw new NotFoundException('Party not found');
    const party = await this.prisma.party.findFirst({ where: { id, role } });
    if (!party) throw new NotFoundException('Party not found');
    return party;
  }

  private async requireSaccoFarmer(saccoId: string, farmerId: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id: farmerId, saccoId } });
    if (!farmer) throw new NotFoundException('Farmer not found');
    return farmer;
  }

  private async requireSaccoOwner(saccoId: string, ownerId: string, user: AuthenticatedParty) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const owner = await this.prisma.party.findFirst({
      where: { id: ownerId, role: 'TRACTOR_OWNER', saccoId },
    });
    if (!owner) throw new NotFoundException('Owner not found or not linked to this SACCO');
    return owner;
  }

  private toSaccoOwnerResponse(owner: {
    id: string;
    name: string;
    phone: string;
    nationalIdNumber: string | null;
    mpesaPayoutNumber: string;
    saccoId: string | null;
    status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
    approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  }) {
    return {
      id: owner.id,
      name: owner.name,
      phone: owner.phone,
      nationalId: owner.nationalIdNumber,
      payoutNumber: owner.mpesaPayoutNumber,
      saccoId: owner.saccoId,
      status: owner.approvalStatus,
      accountStatus: owner.status,
    };
  }

  private async ensureFarmerPhoneAvailable(phone: string, farmerId?: string) {
    const duplicate = await this.prisma.farmer.findUnique({ where: { phone } });
    if (duplicate && duplicate.id !== farmerId) {
      throw new ConflictException('Mobile number already exists');
    }
  }

  private async ensureFarmerNationalIdAvailable(nationalId?: string | null, farmerId?: string) {
    if (!nationalId) return;
    const duplicate = await this.prisma.farmer.findFirst({
      where: { nationalIdNumber: nationalId, ...(farmerId ? { id: { not: farmerId } } : {}) },
    });
    if (duplicate) throw new ConflictException('National ID already exists');
  }

  private throwFarmerUniqueConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      const fields = Array.isArray(target) ? target.map(String) : [String(target ?? '')];
      if (fields.some((field) => field.includes('phone'))) {
        throw new ConflictException('Mobile number already exists');
      }
      if (fields.some((field) => field.includes('nationalIdNumber'))) {
        throw new ConflictException('National ID already exists');
      }
    }
    throw error;
  }

  private jobFilter(filters: JobFilters): Prisma.JobWhereInput {
    const where: Prisma.JobWhereInput = {};
    if (filters.date) where.createdAt = this.dateRange(filters.date);
    if (filters.status) {
      if (!Object.values(JobStatus).includes(filters.status as JobStatus)) {
        throw new BadRequestException('Invalid job status');
      }
      where.status = filters.status as JobStatus;
    }
    return where;
  }

  private dateRange(date: string): Prisma.DateTimeFilter<'Job'> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Date must use YYYY-MM-DD format');
    const start = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException('Invalid date');
    }
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { gte: start, lt: end };
  }

  private currentUtcMonth(): Prisma.DateTimeFilter<'Job'> {
    const now = new Date();
    return {
      gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    };
  }

  private toFarmerResponse(farmer: {
    id: string;
    saccoId: string;
    name: string;
    phone: string;
    location: string | null;
    nationalIdNumber: string | null;
    active: boolean;
  }) {
    return {
      id: farmer.id,
      saccoId: farmer.saccoId,
      name: farmer.name,
      phone: farmer.phone,
      location: farmer.location,
      nationalId: farmer.nationalIdNumber,
      active: farmer.active,
    };
  }

  private toTractorResponse(tractor: {
    id: string;
    ownerPartyId: string;
    registration: string;
    make: string | null;
    model: string | null;
    year: number | null;
    label: string | null;
    notes: string | null;
    status: string;
  }) {
    return {
      id: tractor.id,
      ownerId: tractor.ownerPartyId,
      registrationPlate: tractor.registration,
      make: tractor.make,
      model: tractor.model,
      year: tractor.year,
      nickname: tractor.label,
      notes: tractor.notes ?? '',
      active: tractor.status === 'ACTIVE',
    };
  }

  private toFarmJobResponse(job: FarmJob) {
    const splits = job.payments.flatMap((payment) => payment.splits);
    const splitAmount = (role: string) => splits
      .filter((split) => split.partyRole === role)
      .reduce((total, split) => total + split.amount, 0);
    return {
      id: job.id,
      farmerId: job.farmerId,
      farmerName: job.farmer.name,
      saccoId: job.farmer.saccoId,
      ownerId: job.tractor.ownerPartyId,
      driverId: job.driverId,
      tractorId: job.tractorId,
      acres: job.acres,
      status: job.status,
      total: job.totalAmount,
      totalAmount: job.totalAmount,
      split: {
        tractorOwner: splitAmount('TRACTOR_OWNER'),
        driver: splitAmount('DRIVER'),
        sacco: splitAmount('SACCO'),
        aggregator: splitAmount('AGGREGATOR'),
        payAssure: splitAmount('PLATFORM'),
      },
      createdAt: job.createdAt.toISOString(),
    };
  }
}
