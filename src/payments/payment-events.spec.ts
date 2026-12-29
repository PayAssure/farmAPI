import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createHmac } from 'crypto';
import {
  createPaymentWebhookSignature,
  PaymentEventDispatcherService,
} from './payment-event-dispatcher.service';

test('payment webhook signature uses timestamp and raw JSON body', () => {
  const timestamp = '1735464000';
  const rawBody = '{"eventType":"payment.paid","paymentId":"payment-1","sequence":2}';
  const secret = 'test-secret';
  const expected = `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;

  assert.equal(createPaymentWebhookSignature(timestamp, rawBody, secret), expected);
});

test('payment events are stored with increasing per-payment sequences', async () => {
  let nextSequence = 0;
  const created: Array<{ eventType: string; sequence: number }> = [];
  const tx = {
    payment: {
      findUnique: async () => ({ id: 'payment-1', status: 'PROMPT_SENT', receiptNumber: null }),
      update: async () => ({ id: 'payment-1' }),
    },
    paymentEvent: {
      findFirst: async (args: { orderBy?: { sequence: 'desc' } }) =>
        args.orderBy?.sequence === 'desc'
          ? (nextSequence ? { sequence: nextSequence } : null)
          : null,
      create: async (args: { data: { eventType: string; sequence: number } }) => {
        nextSequence = args.data.sequence;
        created.push(args.data);
        return { id: 'event-row', eventId: 'event-id', timestamp: new Date(), ...args.data };
      },
    },
  };
  const prisma = {
    $transaction: async (operation: (transaction: typeof tx) => unknown) => operation(tx),
    paymentEvent: {
      findMany: async () => [],
    },
  };
  const dispatcher = new PaymentEventDispatcherService(prisma as never);

  await dispatcher.emit({
    paymentId: 'payment-1',
    eventType: 'payment.paid',
    status: 'PAID',
    message: 'Payment received',
  });
  await dispatcher.emit({
    paymentId: 'payment-1',
    eventType: 'payment.payout_processing',
    status: 'PAYOUT_PROCESSING',
    message: 'Processing payout',
  });

  assert.deepEqual(created.map((event) => event.sequence), [1, 2]);
});

test('payment event replay is ordered and grouped by payment', async () => {
  const prisma = {
    paymentEvent: {
      findMany: async (args: { where: { paymentId: string }; orderBy: { sequence: 'asc' } }) => {
        assert.equal(args.where.paymentId, 'payment-1');
        assert.deepEqual(args.orderBy, { sequence: 'asc' });
        return [
          { eventId: 'event-1', sequence: 1, eventType: 'payment.prompt_sent' },
          { eventId: 'event-2', sequence: 2, eventType: 'payment.paid' },
        ];
      },
    },
  };
  const dispatcher = new PaymentEventDispatcherService(prisma as never);

  const events = await dispatcher.replay('payment-1');
  assert.deepEqual(events.map((event: any) => event.sequence), [1, 2]);
});
