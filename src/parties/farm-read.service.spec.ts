import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { AuthenticatedParty } from '../auth/auth-context';
import { EmailService } from '../auth/email.service';
import { PrismaService } from '../common/prisma.service';
import { FarmReadService } from './farm-read.service';

const saccoId = 'sacco-1';
const farmerId = 'farmer-1';
const ownerId = 'owner-1';
const user = {
  sub: 'user-1',
  role: 'USER',
  partyId: saccoId,
  partyRole: 'SACCO',
  status: 'ACTIVE',
  tokenVersion: 0,
} as AuthenticatedParty;

function createService(options: {
  existingPhone?: { id: string; phone: string };
  createError?: Error;
  jobCount?: number;
} = {}) {
  const farmer = {
    id: farmerId,
    saccoId,
    name: 'Mary Farmer',
    phone: '254700000110',
    location: null,
    nationalIdNumber: null,
    active: true,
  };
  const prisma = {
    party: { findFirst: async () => ({ id: saccoId }) },
    farmer: {
      findUnique: async ({ where }: { where: { phone: string } }) =>
        options.existingPhone?.phone === where.phone ? options.existingPhone : null,
      findFirst: async ({ where }: { where: { id?: string; saccoId?: string } }) =>
        where.id === farmerId && where.saccoId === saccoId ? farmer : null,
      create: async () => {
        if (options.createError) throw options.createError;
        return farmer;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => ({ ...farmer, ...data }),
      delete: async () => farmer,
    },
    job: { count: async () => options.jobCount ?? 0 },
  } as unknown as PrismaService;
  return new FarmReadService(prisma, {} as EmailService);
}

function createOwnerService(options: {
  ownerStatus?: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  associatedResourceCount?: number;
} = {}) {
  const owner = {
    id: ownerId,
    role: 'TRACTOR_OWNER',
    name: 'Tractor Owner',
    phone: '254700000001',
    mpesaPayoutNumber: '254700000001',
    nationalIdNumber: null,
    licenceNumber: null,
    status: options.ownerStatus ?? 'SUSPENDED',
    approvalStatus: options.approvalStatus ?? 'REJECTED',
    saccoId,
    ownerPartyId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const count = async () => options.associatedResourceCount ?? 0;
  const prisma = {
    party: {
      findFirst: async ({ where }: { where: { id: string; role: string; saccoId?: string } }) => {
        if (where.id === saccoId && where.role === 'SACCO') return { id: saccoId, role: 'SACCO' };
        if (where.id === ownerId && where.role === 'TRACTOR_OWNER' && where.saccoId === saccoId) return owner;
        return null;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => ({ ...owner, ...data }),
      count,
      delete: async () => owner,
    },
    tractor: { count },
    driverAssignment: { count },
    user: { count },
    split: { count },
    payoutDetailChangeRequest: { count },
  } as unknown as PrismaService;
  return new FarmReadService(prisma, {} as EmailService);
}

test('creating a farmer with an existing phone returns a conflict', async () => {
  const service = createService({ existingPhone: { id: 'farmer-2', phone: '254700000110' } });

  await assert.rejects(
    service.createSaccoFarmer(saccoId, user, { name: 'Another Farmer', phone: '0700000110' }),
    (error: unknown) =>
      error instanceof ConflictException && error.message === 'Mobile number already exists',
  );
});

test('a concurrent duplicate phone insert is reported as a conflict', async () => {
  const duplicateError = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target: ['phone'] },
  });
  const service = createService({ createError: duplicateError });

  await assert.rejects(
    service.createSaccoFarmer(saccoId, user, { name: 'Another Farmer', phone: '0700000110' }),
    (error: unknown) =>
      error instanceof ConflictException && error.message === 'Mobile number already exists',
  );
});

test('updating a farmer without changing its own phone is allowed', async () => {
  const service = createService({ existingPhone: { id: farmerId, phone: '254700000110' } });

  const updated = await service.updateSaccoFarmer(saccoId, farmerId, user, { phone: '0700000110' });

  assert.equal(updated.phone, '254700000110');
});

test('updating a farmer to another farmer phone returns a conflict', async () => {
  const service = createService({ existingPhone: { id: 'farmer-2', phone: '254700000111' } });

  await assert.rejects(
    service.updateSaccoFarmer(saccoId, farmerId, user, { phone: '0700000111' }),
    (error: unknown) =>
      error instanceof ConflictException && error.message === 'Mobile number already exists',
  );
});

test('disabling a farmer marks the farmer inactive', async () => {
  const service = createService();

  const updated = await service.setSaccoFarmerActive(saccoId, farmerId, user, false);

  assert.equal(updated.active, false);
});

test('a farmer with job history cannot be deleted', async () => {
  const service = createService({ jobCount: 1 });

  await assert.rejects(
    service.deleteSaccoFarmer(saccoId, farmerId, user),
    (error: unknown) => error instanceof ConflictException && error.message.includes('disable the farmer instead'),
  );
});

test('a rejected owner can be approved and becomes active', async () => {
  const service = createOwnerService();

  const updated = await service.setSaccoOwnerApproval(saccoId, ownerId, user, 'APPROVED');

  assert.equal(updated.approvalStatus, 'APPROVED');
  assert.equal(updated.status, 'ACTIVE');
});

test('a SACCO cannot manage an owner linked to another SACCO', async () => {
  const service = createOwnerService();

  await assert.rejects(
    service.setSaccoOwnerApproval(saccoId, ownerId, { ...user, partyId: 'other-sacco' }, 'APPROVED'),
    (error: unknown) => error instanceof NotFoundException,
  );
});

test('a SACCO can disable an approved owner and later enable them', async () => {
  const service = createOwnerService({ ownerStatus: 'ACTIVE', approvalStatus: 'APPROVED' });

  const disabled = await service.setSaccoOwnerStatus(saccoId, ownerId, user, 'SUSPENDED');
  const enabled = await service.setSaccoOwnerStatus(saccoId, ownerId, user, 'ACTIVE');

  assert.equal(disabled.status, 'SUSPENDED');
  assert.equal(enabled.status, 'ACTIVE');
});

test('an unapproved owner cannot be enabled through status management', async () => {
  const service = createOwnerService();

  await assert.rejects(
    service.setSaccoOwnerStatus(saccoId, ownerId, user, 'ACTIVE'),
    (error: unknown) => error instanceof Error && error.message === 'Only an approved owner can be enabled',
  );
});

test('an owner with associated resources cannot be deleted', async () => {
  const service = createOwnerService({ associatedResourceCount: 1 });

  await assert.rejects(
    service.deleteSaccoOwner(saccoId, ownerId, user),
    (error: unknown) => error instanceof ConflictException && error.message.includes('disable the owner instead'),
  );
});
