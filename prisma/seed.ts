import 'dotenv/config';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const demoUsers = [
    { id: 'user_sacco_seed', username: 'demo-sacco', email: 'sacco@payassure.farm', password: 'SaccoPass123!', partyId: 'party_sacco_seed' },
    { id: 'user_owner_seed', username: 'demo-owner', email: 'owner@payassure.farm', password: 'OwnerPass123!', partyId: 'party_owner_seed_1' },
    { id: 'user_owner_pending_seed', username: 'pending-owner', email: 'pending-owner@payassure.farm', password: 'PendingOwner123!', partyId: 'party_owner_seed_2' },
    { id: 'user_driver_seed_1', username: 'demo-driver-1', email: 'driver1@payassure.farm', password: 'DriverPass123!', partyId: 'party_driver_seed_1' },
    { id: 'user_driver_seed_2', username: 'demo-driver-2', email: 'driver2@payassure.farm', password: 'DriverPass123!', partyId: 'party_driver_seed_2' },
  ] as const;

  const existingDemoUser = await prisma.user.findFirst({
    where: {
      OR: demoUsers.flatMap((user) => [
        { id: user.id },
        { username: user.username },
        { email: user.email },
        { partyId: user.partyId },
      ]),
    },
    select: { id: true, email: true },
  });
  if (existingDemoUser) {
    console.log(`Demo user ${existingDemoUser.email} already exists; aborting seed to preserve existing users.`);
    return;
  }

  const now = new Date('2026-12-26T12:00:00.000Z');

  const fixedParties = [
    ['aggregator', 'Demo Aggregator', process.env.AGGREGATOR_PHONE || '254700000005', process.env.AGGREGATOR_MPESA_NUMBER || '254700000005'],
    ['platform', 'PayAssure', process.env.PAYASSURE_PHONE || '254700000006', process.env.PAYASSURE_MPESA_NUMBER || '254700000006'],
    ['north_aggregator', 'North Aggregator', '254700000011', '254700000011'],
    ['south_aggregator', 'South Aggregator', '254700000012', '254700000012'],
    ['east_aggregator', 'East Aggregator', '254700000013', '254700000013'],
  ] as const;

  for (const [id, name, phone, mpesaPayoutNumber] of fixedParties) {
    await prisma.fixedPartySetting.upsert({
      where: { id },
      update: { name, phone, mpesaPayoutNumber },
      create: { id, name, phone, mpesaPayoutNumber },
    });
  }

  const serviceTypes = ['plowing', 'herbicide', 'seeds', 'farm_tools', 'transport'];
  const cardValues = [3500, 500, 2200, 1800, 2500];
  for (let i = 0; i < serviceTypes.length; i++) {
    const price = cardValues[i];
    const owner = i === 0 ? 3100 : Math.floor(price * 0.88);
    const driver = i === 0 ? 200 : Math.floor(price * 0.06);
    const sacco = i === 0 ? 100 : Math.floor(price * 0.03);
    const aggregator = i === 0 ? 50 : 0;
    const platform = i === 0 ? 50 : price - owner - driver - sacco - aggregator;

    await prisma.rateCard.upsert({
      where: { serviceType: serviceTypes[i] },
      update: { pricePerAcre: price, tractorOwnerPerAcre: owner, driverPerAcre: driver, saccoPerAcre: sacco, aggregatorPerAcre: aggregator, platformPerAcre: platform, effectiveTo: null },
      create: { id: `rate_${serviceTypes[i]}_seed`, serviceType: serviceTypes[i], pricePerAcre: price, tractorOwnerPerAcre: owner, driverPerAcre: driver, saccoPerAcre: sacco, aggregatorPerAcre: aggregator, platformPerAcre: platform, effectiveFrom: now },
    });
  }

  await prisma.party.upsert({
    where: { id: 'party_sacco_seed' },
    update: { role: 'SACCO', name: 'Demo Sacco', phone: '254700000004', mpesaPayoutNumber: '254700000004', status: 'ACTIVE', approvalStatus: 'APPROVED' },
    create: { id: 'party_sacco_seed', role: 'SACCO', name: 'Demo Sacco', phone: '254700000004', mpesaPayoutNumber: '254700000004', status: 'ACTIVE', approvalStatus: 'APPROVED' },
  });

  for (let i = 1; i <= 2; i++) {
    await prisma.party.upsert({
      where: { id: `party_owner_seed_${i}` },
      update: { role: 'TRACTOR_OWNER', name: `Demo Tractor Owner ${i}`, phone: `2547000000${20 + i}`, mpesaPayoutNumber: `2547000000${20 + i}`, status: i === 1 ? 'ACTIVE' : 'PENDING', approvalStatus: i === 1 ? 'APPROVED' : 'PENDING', saccoId: 'party_sacco_seed' },
      create: { id: `party_owner_seed_${i}`, role: 'TRACTOR_OWNER', name: `Demo Tractor Owner ${i}`, phone: `2547000000${20 + i}`, mpesaPayoutNumber: `2547000000${20 + i}`, status: i === 1 ? 'ACTIVE' : 'PENDING', approvalStatus: i === 1 ? 'APPROVED' : 'PENDING', saccoId: 'party_sacco_seed' },
    });
  }

  for (let i = 1; i <= 2; i++) {
    await prisma.party.upsert({
      where: { id: `party_driver_seed_${i}` },
      update: { role: 'DRIVER', name: `Demo Tractor Driver ${i}`, phone: `2547000000${30 + i}`, mpesaPayoutNumber: `2547000000${30 + i}`, status: 'ACTIVE', approvalStatus: 'APPROVED', saccoId: 'party_sacco_seed' },
      create: { id: `party_driver_seed_${i}`, role: 'DRIVER', name: `Demo Tractor Driver ${i}`, phone: `2547000000${30 + i}`, mpesaPayoutNumber: `2547000000${30 + i}`, status: 'ACTIVE', approvalStatus: 'APPROVED', saccoId: 'party_sacco_seed' },
    });
  }

  for (const demoUser of demoUsers) {
    const passwordHash = await bcrypt.hash(demoUser.password, 10);
    await prisma.user.create({
      data: { id: demoUser.id, username: demoUser.username, email: demoUser.email, passwordHash, role: 'USER', isActive: true, partyId: demoUser.partyId },
    });
  }

  const resetUserIds = [
    'user_sacco_seed',
    'user_owner_seed',
    'user_owner_pending_seed',
    'user_driver_seed_1',
    'user_driver_seed_2',
  ];

  for (let i = 1; i <= 5; i++) {
    await prisma.passwordResetToken.upsert({
      where: { id: `password_reset_seed_${i}` },
      update: { userId: resetUserIds[i - 1], tokenHash: createHash('sha256').update(`seed-reset-token-${i}`).digest('hex'), expiresAt: new Date('2027-12-26T12:00:00.000Z'), usedAt: i === 5 ? now : null },
      create: { id: `password_reset_seed_${i}`, userId: resetUserIds[i - 1], tokenHash: createHash('sha256').update(`seed-reset-token-${i}`).digest('hex'), expiresAt: new Date('2027-12-26T12:00:00.000Z'), usedAt: i === 5 ? now : null },
    });
  }

  for (let i = 1; i <= 5; i++) {
    const ownerId = i <= 3 ? 'party_owner_seed_1' : 'party_owner_seed_2';
    await prisma.tractor.upsert({
      where: { id: `tractor_seed_${i}` },
      update: { registration: `KDA 123${i}A`, label: `Demo Tractor ${i}`, ownerPartyId: ownerId, status: i === 5 ? 'SUSPENDED' : 'ACTIVE' },
      create: { id: `tractor_seed_${i}`, registration: `KDA 123${i}A`, label: `Demo Tractor ${i}`, ownerPartyId: ownerId, status: i === 5 ? 'SUSPENDED' : 'ACTIVE' },
    });

    await prisma.driverAssignment.upsert({
      where: { id: `assignment_seed_${i}` },
      update: { driverId: i % 2 === 0 ? 'party_driver_seed_2' : 'party_driver_seed_1', tractorId: `tractor_seed_${i}`, ownerId, activeFrom: now, activeTo: i === 5 ? now : null },
      create: { id: `assignment_seed_${i}`, driverId: i % 2 === 0 ? 'party_driver_seed_2' : 'party_driver_seed_1', tractorId: `tractor_seed_${i}`, ownerId, activeFrom: now, activeTo: i === 5 ? now : null },
    });

    await prisma.farmer.upsert({
      where: { id: `farmer_seed_${i}` },
      update: { name: `Demo Farmer ${i}`, phone: `2547000001${i}0`, saccoId: 'party_sacco_seed' },
      create: { id: `farmer_seed_${i}`, name: `Demo Farmer ${i}`, phone: `2547000001${i}0`, saccoId: 'party_sacco_seed' },
    });
  }

  for (let i = 1; i <= 5; i++) {
    const acres = i;
    const total = acres * 3500;
    const status = (['SPLIT_COMPLETED', 'AWAITING_PAYMENT', 'FAILED', 'PAID', 'CREATED'] as const)[i - 1];
    await prisma.job.upsert({
      where: { id: `job_seed_${i}` },
      update: { driverId: i % 2 === 0 ? 'party_driver_seed_2' : 'party_driver_seed_1', tractorId: `tractor_seed_${i}`, farmerId: `farmer_seed_${i}`, acres, totalAmount: total, status },
      create: { id: `job_seed_${i}`, driverId: i % 2 === 0 ? 'party_driver_seed_2' : 'party_driver_seed_1', tractorId: `tractor_seed_${i}`, farmerId: `farmer_seed_${i}`, acres, totalAmount: total, status, createdAt: now },
    });

    await prisma.payment.upsert({
      where: { id: `payment_seed_${i}` },
      update: { jobId: `job_seed_${i}`, merchantRequestId: `seed-merchant-request-${i}`, checkoutRequestId: `seed-checkout-request-${i}`, requestId: `seed-request-${i}`, receiptNumber: `SEED-QAA100${i}`, amount: total, status: i === 3 ? 'FAILED' : i === 2 ? 'PENDING' : 'SUCCESSFUL', rawCallbackPayload: { seed: true, resultCode: i === 3 ? 1 : 0 }, callbackReceivedAt: i === 2 ? null : now, mismatchReason: i === 3 ? 'Seed mismatch example' : null, idempotencyKey: `seed-payment-job_seed_${i}` },
      create: { id: `payment_seed_${i}`, jobId: `job_seed_${i}`, merchantRequestId: `seed-merchant-request-${i}`, checkoutRequestId: `seed-checkout-request-${i}`, requestId: `seed-request-${i}`, receiptNumber: `SEED-QAA100${i}`, amount: total, status: i === 3 ? 'FAILED' : i === 2 ? 'PENDING' : 'SUCCESSFUL', rawCallbackPayload: { seed: true, resultCode: i === 3 ? 1 : 0 }, callbackReceivedAt: i === 2 ? null : now, mismatchReason: i === 3 ? 'Seed mismatch example' : null, idempotencyKey: `seed-payment-job_seed_${i}`, createdAt: now },
    });

    const shares: Array<[
      'TRACTOR_OWNER' | 'DRIVER' | 'SACCO' | 'AGGREGATOR' | 'PLATFORM',
      string | null,
      number,
      'PENDING' | 'SUBMITTED' | 'SUCCESSFUL' | 'FAILED'
    ]> = [
      ['TRACTOR_OWNER', 'party_owner_seed_1', 3100 * acres, 'SUCCESSFUL'],
      ['DRIVER', i % 2 === 0 ? 'party_driver_seed_2' : 'party_driver_seed_1', 200 * acres, i === 3 ? 'FAILED' : 'SUBMITTED'],
      ['SACCO', 'party_sacco_seed', 100 * acres, i === 3 ? 'FAILED' : 'SUCCESSFUL'],
      ['AGGREGATOR', null, 50 * acres, 'SUCCESSFUL'],
      ['PLATFORM', null, 50 * acres, 'SUCCESSFUL'],
    ];

    for (let s = 0; s < shares.length; s++) {
      const [role, partyId, amount, payoutStatus] = shares[s];
      const splitId = `split_seed_${i}_${s + 1}`;
      await prisma.split.upsert({
        where: { id: splitId },
        update: { paymentId: `payment_seed_${i}`, partyId, partyRole: role, payoutReference: `SEED-PAYOUT-${i}-${s + 1}`, payoutStatus, amount, payoutSnapshot: { role, amount, acres, seededAt: now.toISOString() }, idempotencyKey: `seed-split-payment_seed_${i}-${role}` },
        create: { id: splitId, paymentId: `payment_seed_${i}`, partyId, partyRole: role, payoutReference: `SEED-PAYOUT-${i}-${s + 1}`, payoutStatus, amount, payoutSnapshot: { role, amount, acres, seededAt: now.toISOString() }, idempotencyKey: `seed-split-payment_seed_${i}-${role}`, createdAt: now },
      });
    }
  }

  for (let i = 1; i <= 5; i++) {
    await prisma.payoutDetailChangeRequest.upsert({
      where: { id: `payout_change_seed_${i}` },
      update: { partyId: i % 2 === 0 ? 'party_driver_seed_1' : 'party_owner_seed_1', oldDetails: { mpesaPayoutNumber: i % 2 === 0 ? '254700000031' : '254700000021' }, newDetails: { mpesaPayoutNumber: `2547000009${i}0` }, verificationCodeHash: createHash('sha256').update(`12345${i}`).digest('hex'), status: i === 1 ? 'VERIFIED' : i === 5 ? 'EXPIRED' : 'PENDING', verifiedAt: i === 1 ? now : null, expiresAt: new Date('2027-12-26T12:00:00.000Z') },
      create: { id: `payout_change_seed_${i}`, partyId: i % 2 === 0 ? 'party_driver_seed_1' : 'party_owner_seed_1', oldDetails: { mpesaPayoutNumber: i % 2 === 0 ? '254700000031' : '254700000021' }, newDetails: { mpesaPayoutNumber: `2547000009${i}0` }, verificationCodeHash: createHash('sha256').update(`12345${i}`).digest('hex'), status: i === 1 ? 'VERIFIED' : i === 5 ? 'EXPIRED' : 'PENDING', verifiedAt: i === 1 ? now : null, expiresAt: new Date('2027-12-26T12:00:00.000Z'), createdAt: now },
    });

    await prisma.mpesaRequestLog.upsert({
      where: { id: `mpesa_request_log_seed_${i}` },
      update: { endpoint: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', method: 'POST', path: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', queryParams: { seed: i }, pathParams: i <= 3 ? {} : { splitId: 'split_seed_1_1' } },
      create: { id: `mpesa_request_log_seed_${i}`, endpoint: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', method: 'POST', path: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', queryParams: { seed: i }, pathParams: i <= 3 ? {} : { splitId: 'split_seed_1_1' }, createdAt: now },
    });
  }

  console.log('Seeded at least five records in every PayAssure Farm table.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => prisma.$disconnect());
