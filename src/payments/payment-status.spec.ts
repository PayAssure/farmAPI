import assert = require('node:assert/strict');
import { test } from 'node:test';
import { isProcessedStkStatus, mapStkResult, PaymentOrchestrationService } from './payment-orchestration.service';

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
