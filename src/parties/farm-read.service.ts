import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { JobStatus, PartyRole, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';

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
  constructor(private readonly prisma: PrismaService) {}

  async saccoFarmers(saccoId: string, user: AuthenticatedParty, search?: string) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const farmers = await this.prisma.farmer.findMany({
      where: {
        saccoId,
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

  async saccoOwners(saccoId: string, user: AuthenticatedParty) {
    await this.requireActorParty(saccoId, 'SACCO', user);
    const owners = await this.prisma.party.findMany({
      where: { saccoId, role: 'TRACTOR_OWNER' },
      orderBy: { name: 'asc' },
    });
    return owners.map((owner) => ({
      id: owner.id,
      name: owner.name,
      phone: owner.phone,
      nationalId: owner.nationalIdNumber,
      payoutNumber: owner.mpesaPayoutNumber,
      saccoId: owner.saccoId,
      status: owner.approvalStatus,
    }));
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
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const tractors = await this.prisma.tractor.findMany({
      where: { ownerPartyId: ownerId },
      orderBy: { registration: 'asc' },
    });
    return tractors.map((tractor) => this.toTractorResponse(tractor));
  }

  async ownerDrivers(ownerId: string, user: AuthenticatedParty) {
    await this.requireActorParty(ownerId, 'TRACTOR_OWNER', user);
    const assignments = await this.prisma.driverAssignment.findMany({
      where: { ownerId, activeTo: null },
      include: {
        driver: { include: { user: { select: { mustChangePassword: true } } } },
        tractor: true,
      },
      orderBy: { activeFrom: 'desc' },
    });
    const drivers = new Map<string, (typeof assignments)[number]>();
    for (const assignment of assignments) {
      if (assignment.driver.role === 'DRIVER' && !drivers.has(assignment.driverId)) {
        drivers.set(assignment.driverId, assignment);
      }
    }
    return [...drivers.values()].map(({ driver, tractor }) => ({
      id: driver.id,
      ownerId,
      name: driver.name,
      phone: driver.phone,
      nationalId: driver.nationalIdNumber,
      licenceNumber: driver.licenceNumber,
      payoutNumber: driver.mpesaPayoutNumber,
      tractorId: tractor.id,
      active: driver.status === 'ACTIVE' && driver.approvalStatus === 'APPROVED' && tractor.status === 'ACTIVE',
      mustChangePassword: driver.user?.mustChangePassword ?? false,
    }));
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

  private async requireActorParty(id: string, role: PartyRole, user: AuthenticatedParty) {
    if (user.partyRole !== role) throw new ForbiddenException('This account role is not allowed to access this resource');
    if (user.partyId !== id) throw new NotFoundException('Party not found');
    const party = await this.prisma.party.findFirst({ where: { id, role } });
    if (!party) throw new NotFoundException('Party not found');
    return party;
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
