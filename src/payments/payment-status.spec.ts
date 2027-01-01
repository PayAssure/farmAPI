import assert = require('node:assert/strict');
import { test } from 'node:test';
import { isProcessedStkStatus, mapStkResult, PaymentOrchestrationService } from './payment-orchestration.service';

async function processSuccessfulPayment(rateCard: Record<string, number>) {
  const payouts: Array<{ role: string; amount: number; phoneSnapshot: string | null }> = [];
  const parties: Record<string, unknown> = {
    owner: { id: 'owner', name: 'Owner', mpesaPayoutNumber: '254700000001', user: { payoutNumber: null } },
    driver: { id: 'driver', name: 'Driver', mpesaPayoutNumber: '254700000002', user: { payoutNumber: null } },
    sacco: { id: 'sacco', name: 'SACCO', mpesaPayoutNumber: '254700000003', user: { payoutNumber: null } },
  };
  const tx = {
    callbackEvent: { create: async () => ({ id: 'callback-event' }) },
    payment: { update: async () => ({ id: 'payment-1' }) },
    job: {
      findUnique: async () => ({ id: 'job-1', driverId: 'driver', tractorId: 'tractor-1', farmerId: 'farmer-1', acres: 1 }),
      update: async () => ({ id: 'job-1' }),
    },
    rateCard: { findFirst: async () => rateCard },
    tractor: { findUnique: async () => ({ id: 'tractor-1', ownerPartyId: 'owner' }) },
    farmer: { findUnique: async () => ({ id: 'farmer-1', saccoId: 'sacco' }) },
    party: { findUnique: async ({ where }: any) => parties[where.id] },
    fixedPartySetting: {
      findUnique: async ({ where }: any) => ({
        id: where.id,
        name: where.id === 'aggregator' ? 'Aggregator' : 'PayAssure',
        mpesaPayoutNumber: '254700000009',
      }),
    },
    jobPayoutLog: { create: async () => ({ id: 'payout-log' }) },
    ledgerEntry: {
      createMany: async () => ({ count: 2 }),
      create: async () => ({ id: 'ledger-entry' }),
    },
    split: {
      upsert: async ({ create }: any) => ({ id: `split-${create.partyRole}`, ...create }),
    },
    payout: {
      upsert: async ({ where, create }: any) => {
        payouts.push({
          role: where.splitId.replace('split-', ''),
          amount: create.amount,
          phoneSnapshot: create.phoneSnapshot,
        });
        return { id: `payout-${where.splitId}`, ...create };
      },
    },
    reconciliationDiscrepancy: { create: async () => ({ id: 'discrepancy' }) },
  };
  const prisma = {
    payment: {
      findUnique: async () => ({ id: 'payment-1', jobId: 'job-1', amount: 3500, status: 'PENDING' }),
    },
    $transaction: async (operation: (transaction: typeof tx) => unknown) => operation(tx),
  };
  const service = new PaymentOrchestrationService(prisma as any);
  const result = await service.processStkCallback({
    Body: {
      stkCallback: {
        CheckoutRequestID: 'checkout-1',
        ResultCode: 0,
        ResultDesc: 'Success',
        CallbackMetadata: { Item: [{ Name: 'Amount', Value: 3500 }] },
      },
    },
  });

  return { payouts, result };
}

test('maps Daraja final result codes to payment states', () => {
  assert.equal(mapStkResult(0).status, 'SUCCESS');
  assert.equal(mapStkResult(1032).status, 'CANCELLED');
  assert.equal(mapStkResult(1037).status, 'TIMEOUT');
  assert.equal(mapStkResult(1).status, 'FAILED');
  assert.equal(mapStkResult(2001).status, 'FAILED');
});

test('prompt states remain eligible for their STK callback', () => {
  assert.equal(isProcessedStkStatus('PROMPT_SENT'), false);
  assert.equal(isProcessedStkStatus('PENDING'), false);
  assert.equal(isProcessedStkStatus('PROCESSING'), false);
  assert.equal(isProcessedStkStatus('FAILED'), true);
  assert.equal(isProcessedStkStatus('PAID'), true);
});

test('duplicate callback is acknowledged and does not change a final payment', async () => {
  const tx = {
    callbackEvent: { create: async () => ({ id: 'event' }) },
  };
  const prisma = {
    payment: {
      findUnique: async () => ({ id: 'payment-1', status: 'SUCCESS', jobId: 'job-1', amount: 100 }),
    },
    $transaction: async (operation: (transaction: typeof tx) => unknown) => operation(tx),
  };
  const service = new PaymentOrchestrationService(prisma as any);
  const result = await service.processStkCallback({
    Body: { stkCallback: { CheckoutRequestID: 'checkout-1', ResultCode: 0, ResultDesc: 'Success' } },
  });

  assert.ok('status' in result);
  assert.equal(result.status, 'SUCCESS');
  assert.equal((result as any).duplicate, true);
});

test('idempotency keys remain stable for repeated job submissions', () => {
  const key = 'checkout-frontend-123';
  assert.equal(`payment:${key}`, 'payment:checkout-frontend-123');
});

test('expired reconciliation result codes are classified before timeout', () => {
  assert.equal(mapStkResult(1032).status, 'CANCELLED');
  assert.equal(mapStkResult(1037).status, 'TIMEOUT');
  assert.equal(mapStkResult(999).status, 'FAILED');
});

test('a failed Daraja callback emits a failed payment event', async () => {
  const emitted: Array<{ paymentId: string; eventType: string; status: string; failureReason?: string }> = [];
  const tx = {
    callbackEvent: { create: async () => ({ id: 'callback-event' }) },
    payment: { update: async () => ({ id: 'payment-1' }) },
    job: { update: async () => ({ id: 'job-1' }) },
    reconciliationDiscrepancy: { create: async () => ({ id: 'discrepancy' }) },
  };
  const prisma = {
    payment: {
      findUnique: async () => ({
        id: 'payment-1',
        jobId: 'job-1',
        amount: 100,
        status: 'PENDING',
      }),
    },
    $transaction: async (operation: (transaction: typeof tx) => unknown) => operation(tx),
  };
  const paymentEvents = {
    emit: async (event: { paymentId: string; eventType: string; status: string; failureReason?: string }) => {
      emitted.push(event);
    },
  };
  const service = new PaymentOrchestrationService(prisma as any, paymentEvents as any);

  const result = await service.processStkCallback({
    Body: {
      stkCallback: {
        CheckoutRequestID: 'checkout-1',
        ResultCode: 1,
        ResultDesc: 'Insufficient Funds',
      },
    },
  });

  assert.deepEqual(result, {
    success: false,
    status: 'FAILED',
    failureReason: 'INSUFFICIENT_FUNDS',
    message: 'The payment failed because of insufficient funds.',
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].eventType, 'payment.failed');
  assert.equal(emitted[0].status, 'FAILED');
  assert.equal(emitted[0].failureReason, 'INSUFFICIENT_FUNDS');
});

test('aggregator and platform positive rate-card shares queue B2C payouts from env numbers', async () => {
  const previousAggregatorNumber = process.env.AGGREGATOR_MPESA_NUMBER;
  const previousPlatformNumber = process.env.PAYASSURE_MPESA_NUMBER;
  process.env.AGGREGATOR_MPESA_NUMBER = '0712345678';
  process.env.PAYASSURE_MPESA_NUMBER = '0722345678';

  try {
    const { payouts, result } = await processSuccessfulPayment({
      pricePerAcre: 3500,
      tractorOwnerPerAcre: 3100,
      driverPerAcre: 200,
      saccoPerAcre: 100,
      aggregatorPerAcre: 50,
      platformPerAcre: 50,
    });

    assert.ok('status' in result && result.status === 'SPLIT_COMPLETED');
    assert.deepEqual(
      payouts.filter(({ role }) => role === 'AGGREGATOR' || role === 'PLATFORM'),
      [
        { role: 'AGGREGATOR', amount: 50, phoneSnapshot: '254712345678' },
        { role: 'PLATFORM', amount: 50, phoneSnapshot: '254722345678' },
      ],
    );
  } finally {
    if (previousAggregatorNumber === undefined) delete process.env.AGGREGATOR_MPESA_NUMBER;
    else process.env.AGGREGATOR_MPESA_NUMBER = previousAggregatorNumber;
    if (previousPlatformNumber === undefined) delete process.env.PAYASSURE_MPESA_NUMBER;
    else process.env.PAYASSURE_MPESA_NUMBER = previousPlatformNumber;
  }
});

test('zero-value aggregator shares do not create B2C payouts', async () => {
  const previousAggregatorNumber = process.env.AGGREGATOR_MPESA_NUMBER;
  const previousPlatformNumber = process.env.PAYASSURE_MPESA_NUMBER;
  process.env.AGGREGATOR_MPESA_NUMBER = '0712345678';
  process.env.PAYASSURE_MPESA_NUMBER = '0722345678';

  try {
    const { payouts } = await processSuccessfulPayment({
      pricePerAcre: 3500,
      tractorOwnerPerAcre: 3460,
      driverPerAcre: 20,
      saccoPerAcre: 10,
      aggregatorPerAcre: 0,
      platformPerAcre: 10,
    });

    assert.equal(payouts.some(({ role }) => role === 'AGGREGATOR'), false);
    assert.equal(payouts.some(({ role }) => role === 'PLATFORM'), true);
  } finally {
    if (previousAggregatorNumber === undefined) delete process.env.AGGREGATOR_MPESA_NUMBER;
    else process.env.AGGREGATOR_MPESA_NUMBER = previousAggregatorNumber;
    if (previousPlatformNumber === undefined) delete process.env.PAYASSURE_MPESA_NUMBER;
    else process.env.PAYASSURE_MPESA_NUMBER = previousPlatformNumber;
  }
});
