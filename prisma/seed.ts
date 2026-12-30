import 'dotenv/config';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const demoUsers = [
    { id: 'user_sacco_seed', username: 'demo-sacco', email: 'sacco@payassure.farm', password: 'SaccoPass123!', partyId: 'party_sacco_seed', payoutNumber: '254700000004' },
    { id: 'user_owner_seed', username: 'demo-owner', email: 'owner@payassure.farm', password: 'OwnerPass123!', partyId: 'party_owner_seed_1', payoutNumber: '254700000021' },
    { id: 'user_owner_pending_seed', username: 'pending-owner', email: 'pending-owner@payassure.farm', password: 'PendingOwner123!', partyId: 'party_owner_seed_2', payoutNumber: '254700000022' },
    { id: 'user_driver_seed_1', username: 'demo-driver-1', email: 'driver1@payassure.farm', password: 'DriverPass123!', partyId: 'party_driver_seed_1', payoutNumber: '254700000031' },
    { id: 'user_driver_seed_2', username: 'demo-driver-2', email: 'driver2@payassure.farm', password: 'DriverPass123!', partyId: 'party_driver_seed_2', payoutNumber: '254700000032' },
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

  const now = new Date();
  const tokenExpiresAt = new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), now.getUTCDate()));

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
      update: { role: 'TRACTOR_OWNER', name: `Demo Tractor Owner ${i}`, phone: `2547000000${20 + i}`, mpesaPayoutNumber: `2547000000${20 + i}`, nationalIdNumber: `SEED-OWNER-${i}`, status: i === 1 ? 'ACTIVE' : 'PENDING', approvalStatus: i === 1 ? 'APPROVED' : 'PENDING', saccoId: 'party_sacco_seed' },
      create: { id: `party_owner_seed_${i}`, role: 'TRACTOR_OWNER', name: `Demo Tractor Owner ${i}`, phone: `2547000000${20 + i}`, mpesaPayoutNumber: `2547000000${20 + i}`, nationalIdNumber: `SEED-OWNER-${i}`, status: i === 1 ? 'ACTIVE' : 'PENDING', approvalStatus: i === 1 ? 'APPROVED' : 'PENDING', saccoId: 'party_sacco_seed' },
    });
  }

  for (let i = 1; i <= 2; i++) {
    await prisma.party.upsert({
      where: { id: `party_driver_seed_${i}` },
      update: { role: 'DRIVER', name: `Demo Tractor Driver ${i}`, phone: `2547000000${30 + i}`, mpesaPayoutNumber: `2547000000${30 + i}`, nationalIdNumber: `SEED-DRIVER-${i}`, licenceNumber: `SEED-DL-${i}`, status: 'ACTIVE', approvalStatus: 'APPROVED', saccoId: 'party_sacco_seed', ownerPartyId: `party_owner_seed_${i}` },
      create: { id: `party_driver_seed_${i}`, role: 'DRIVER', name: `Demo Tractor Driver ${i}`, phone: `2547000000${30 + i}`, mpesaPayoutNumber: `2547000000${30 + i}`, nationalIdNumber: `SEED-DRIVER-${i}`, licenceNumber: `SEED-DL-${i}`, status: 'ACTIVE', approvalStatus: 'APPROVED', saccoId: 'party_sacco_seed', ownerPartyId: `party_owner_seed_${i}` },
    });
  }

  for (const demoUser of demoUsers) {
    const passwordHash = await bcrypt.hash(demoUser.password, 10);
    await prisma.user.create({
      data: { id: demoUser.id, username: demoUser.username, email: demoUser.email, passwordHash, role: 'USER', isActive: true, partyId: demoUser.partyId, payoutNumber: demoUser.payoutNumber },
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
      update: { userId: resetUserIds[i - 1], tokenHash: createHash('sha256').update(`seed-reset-token-${i}`).digest('hex'), expiresAt: tokenExpiresAt, usedAt: i === 5 ? now : null },
      create: { id: `password_reset_seed_${i}`, userId: resetUserIds[i - 1], tokenHash: createHash('sha256').update(`seed-reset-token-${i}`).digest('hex'), expiresAt: tokenExpiresAt, usedAt: i === 5 ? now : null },
    });
  }

  const tractorSeeds = [
    { id: 'tractor_seed_1', ownerId: 'party_owner_seed_1', registration: 'KDA 123A', label: 'Red tractor' },
    { id: 'tractor_seed_2', ownerId: 'party_owner_seed_1', registration: 'KDA 124A', label: 'Blue tractor' },
    { id: 'tractor_seed_3', ownerId: 'party_owner_seed_2', registration: 'KDA 125A', label: 'Owner 2 tractor' },
  ] as const;
  for (const [index, tractorSeed] of tractorSeeds.entries()) {
    await prisma.tractor.upsert({
      where: { id: tractorSeed.id },
      update: { registration: tractorSeed.registration, label: tractorSeed.label, make: 'New Holland', model: 'TT75', year: 2024, notes: '', ownerPartyId: tractorSeed.ownerId, status: 'ACTIVE' },
      create: { id: tractorSeed.id, registration: tractorSeed.registration, label: tractorSeed.label, make: 'New Holland', model: 'TT75', year: 2024, notes: '', ownerPartyId: tractorSeed.ownerId, status: 'ACTIVE', createdAt: now },
    });

    if (index < 2) {
      const driverId = index === 0 ? 'party_driver_seed_1' : 'party_driver_seed_2';
      await prisma.driverAssignment.upsert({
        where: { id: `assignment_seed_${index + 1}` },
        update: { driverId, tractorId: tractorSeed.id, ownerId: tractorSeed.ownerId, activeFrom: now, activeTo: null },
        create: { id: `assignment_seed_${index + 1}`, driverId, tractorId: tractorSeed.id, ownerId: tractorSeed.ownerId, activeFrom: now },
      });
    }
  }

  for (let i = 1; i <= 5; i++) {
    await prisma.farmer.upsert({
      where: { id: `farmer_seed_${i}` },
      update: { name: `Demo Farmer ${i}`, phone: `2547000001${i}0`, location: 'Nakuru', nationalIdNumber: `SEED-FARMER-${i}`, active: true, saccoId: 'party_sacco_seed' },
      create: { id: `farmer_seed_${i}`, name: `Demo Farmer ${i}`, phone: `2547000001${i}0`, location: 'Nakuru', nationalIdNumber: `SEED-FARMER-${i}`, active: true, saccoId: 'party_sacco_seed', createdAt: now },
    });
  }

  const plowingRate = await prisma.rateCard.findUnique({ where: { serviceType: 'plowing' } });
  if (!plowingRate) throw new Error('Plowing rate card was not seeded');

  const completedJobSeeds = [
    { number: 1, acres: 1, driverId: 'party_driver_seed_1', tractorId: 'tractor_seed_1', farmerId: 'farmer_seed_1' },
    { number: 2, acres: 2, driverId: 'party_driver_seed_2', tractorId: 'tractor_seed_2', farmerId: 'farmer_seed_2' },
    { number: 3, acres: 3, driverId: 'party_driver_seed_1', tractorId: 'tractor_seed_1', farmerId: 'farmer_seed_3' },
    { number: 4, acres: 4, driverId: 'party_driver_seed_2', tractorId: 'tractor_seed_2', farmerId: 'farmer_seed_4' },
    { number: 5, acres: 5, driverId: 'party_driver_seed_1', tractorId: 'tractor_seed_1', farmerId: 'farmer_seed_5' },
  ] as const;

  for (const jobSeed of completedJobSeeds) {
    const { number, acres, driverId, tractorId, farmerId } = jobSeed;
    const jobId = `job_seed_${number}`;
    const paymentId = `payment_seed_${number}`;
    const total = acres * plowingRate.pricePerAcre;
    await prisma.job.upsert({
      where: { id: jobId },
      update: { driverId, tractorId, farmerId, acres, totalAmount: total, status: 'SPLIT_COMPLETED', createdAt: now },
      create: { id: jobId, driverId, tractorId, farmerId, acres, totalAmount: total, status: 'SPLIT_COMPLETED', createdAt: now },
    });

    await prisma.payment.upsert({
      where: { id: paymentId },
      update: { jobId, merchantRequestId: `seed-merchant-request-${number}`, checkoutRequestId: `seed-checkout-request-${number}`, requestId: `seed-request-${number}`, receiptNumber: `SEED-QAA100${number}`, amount: total, expectedAmount: total, receivedAmount: total, status: 'SUCCESS', rawCallbackPayload: { seed: true, resultCode: 0 }, callbackReceivedAt: now, mismatchReason: null, idempotencyKey: `seed-payment-job_seed_${number}`, statusMessage: 'Payment succeeded', resultCode: 0, expiresAt: now, completedAt: now, createdAt: now },
      create: { id: paymentId, jobId, merchantRequestId: `seed-merchant-request-${number}`, checkoutRequestId: `seed-checkout-request-${number}`, requestId: `seed-request-${number}`, receiptNumber: `SEED-QAA100${number}`, amount: total, expectedAmount: total, receivedAmount: total, status: 'SUCCESS', rawCallbackPayload: { seed: true, resultCode: 0 }, callbackReceivedAt: now, idempotencyKey: `seed-payment-job_seed_${number}`, statusMessage: 'Payment succeeded', resultCode: 0, expiresAt: now, completedAt: now, createdAt: now },
    });

    const shares: Array<[
      'TRACTOR_OWNER' | 'DRIVER' | 'SACCO' | 'AGGREGATOR' | 'PLATFORM',
      string | null,
      number
    ]> = [
      ['TRACTOR_OWNER', 'party_owner_seed_1', plowingRate.tractorOwnerPerAcre * acres],
      ['DRIVER', driverId, plowingRate.driverPerAcre * acres],
      ['SACCO', 'party_sacco_seed', plowingRate.saccoPerAcre * acres],
      ['AGGREGATOR', null, plowingRate.aggregatorPerAcre * acres],
      ['PLATFORM', null, plowingRate.platformPerAcre * acres],
    ];

    for (let s = 0; s < shares.length; s++) {
      const [role, partyId, amount] = shares[s];
      const splitId = `split_seed_${number}_${s + 1}`;
      await prisma.split.upsert({
        where: { id: splitId },
        update: { paymentId, partyId, partyRole: role, payoutReference: `SEED-PAYOUT-${number}-${s + 1}`, payoutStatus: 'SUCCESSFUL', amount, payoutSnapshot: { role, amount, acres, seededAt: now.toISOString() }, idempotencyKey: `seed-split-payment_seed_${number}-${role}` },
        create: { id: splitId, paymentId, partyId, partyRole: role, payoutReference: `SEED-PAYOUT-${number}-${s + 1}`, payoutStatus: 'SUCCESSFUL', amount, payoutSnapshot: { role, amount, acres, seededAt: now.toISOString() }, idempotencyKey: `seed-split-payment_seed_${number}-${role}`, createdAt: now },
      });
      if (role === 'TRACTOR_OWNER' || role === 'DRIVER' || role === 'SACCO') {
        await prisma.payout.upsert({
          where: { splitId },
          update: { status: 'SUCCESSFUL', amount, providerConversationId: `SEED-CONVERSATION-${number}-${s + 1}`, dispatchedAt: now },
          create: { id: `payout_seed_${number}_${s + 1}`, splitId, status: 'SUCCESSFUL', amount, providerConversationId: `SEED-CONVERSATION-${number}-${s + 1}`, dispatchedAt: now, createdAt: now },
        });
      }
    }
  }

  const pendingJobCreatedAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 25, 12));
  await prisma.job.upsert({
    where: { id: 'job_seed_awaiting_payment' },
    update: { driverId: 'party_driver_seed_1', tractorId: 'tractor_seed_1', farmerId: 'farmer_seed_1', acres: 1, totalAmount: plowingRate.pricePerAcre, status: 'AWAITING_PAYMENT', createdAt: pendingJobCreatedAt },
    create: { id: 'job_seed_awaiting_payment', driverId: 'party_driver_seed_1', tractorId: 'tractor_seed_1', farmerId: 'farmer_seed_1', acres: 1, totalAmount: plowingRate.pricePerAcre, status: 'AWAITING_PAYMENT', createdAt: pendingJobCreatedAt },
  });
  await prisma.payment.upsert({
    where: { id: 'payment_seed_awaiting_payment' },
    update: { jobId: 'job_seed_awaiting_payment', merchantRequestId: 'seed-pending-merchant-request', checkoutRequestId: null, requestId: 'seed-pending-request', receiptNumber: null, amount: plowingRate.pricePerAcre, expectedAmount: plowingRate.pricePerAcre, receivedAmount: null, status: 'PENDING', rawCallbackPayload: Prisma.DbNull, callbackReceivedAt: null, mismatchReason: null, idempotencyKey: 'seed-payment-job_seed_awaiting_payment', createdAt: pendingJobCreatedAt },
    create: { id: 'payment_seed_awaiting_payment', jobId: 'job_seed_awaiting_payment', merchantRequestId: 'seed-pending-merchant-request', requestId: 'seed-pending-request', amount: plowingRate.pricePerAcre, expectedAmount: plowingRate.pricePerAcre, status: 'PENDING', idempotencyKey: 'seed-payment-job_seed_awaiting_payment', createdAt: pendingJobCreatedAt },
  });

  for (let i = 1; i <= 5; i++) {
    await prisma.payoutDetailChangeRequest.upsert({
      where: { id: `payout_change_seed_${i}` },
      update: { partyId: i % 2 === 0 ? 'party_driver_seed_1' : 'party_owner_seed_1', oldDetails: { mpesaPayoutNumber: i % 2 === 0 ? '254700000031' : '254700000021' }, newDetails: { mpesaPayoutNumber: `2547000009${i}0` }, verificationCodeHash: createHash('sha256').update(`12345${i}`).digest('hex'), status: i === 1 ? 'VERIFIED' : i === 5 ? 'EXPIRED' : 'PENDING', verifiedAt: i === 1 ? now : null, expiresAt: tokenExpiresAt },
      create: { id: `payout_change_seed_${i}`, partyId: i % 2 === 0 ? 'party_driver_seed_1' : 'party_owner_seed_1', oldDetails: { mpesaPayoutNumber: i % 2 === 0 ? '254700000031' : '254700000021' }, newDetails: { mpesaPayoutNumber: `2547000009${i}0` }, verificationCodeHash: createHash('sha256').update(`12345${i}`).digest('hex'), status: i === 1 ? 'VERIFIED' : i === 5 ? 'EXPIRED' : 'PENDING', verifiedAt: i === 1 ? now : null, expiresAt: tokenExpiresAt, createdAt: now },
    });

    await prisma.mpesaRequestLog.upsert({
      where: { id: `mpesa_request_log_seed_${i}` },
      update: { endpoint: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', method: 'POST', path: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', queryParams: { seed: i }, pathParams: i <= 3 ? {} : { splitId: 'split_seed_1_1' } },
      create: { id: `mpesa_request_log_seed_${i}`, endpoint: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', method: 'POST', path: i <= 3 ? '/payments/callbacks/mpesa' : '/payments/callbacks/b2c-result/split_1', queryParams: { seed: i }, pathParams: i <= 3 ? {} : { splitId: 'split_seed_1_1' }, createdAt: now },
    });
  }

  console.log('Seeded demo records across every PayAssure Farm table.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => prisma.$disconnect());
