import { Injectable } from '@nestjs/common';

@Injectable()
export class MpesaService {
  private get baseUrl() {
    return process.env.MPESA_ENVIRONMENT === 'production'
      ? 'https://api.safaricom.co.ke'
      : 'https://sandbox.safaricom.co.ke';
  }

  async getAccessToken(): Promise<string> {
    const credentials = Buffer.from(`${process.env.MPESA_CONSUMER_KEY || ''}:${process.env.MPESA_CONSUMER_SECRET || ''}`).toString('base64');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
        headers: { Authorization: `Basic ${credentials}` },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error('M-Pesa authentication failed');
    const data = await response.json() as { access_token: string };
    return data.access_token;
  }

  async stkPush(phone: string, amount: number, accountReference: string, requestId: string) {
    const token = await this.getAccessToken();
    const callbackUrl = `${(process.env.MPESA_CALLBACK_URL || '').replace(/\/+$/, '')}/payments/callbacks/mpesa`;
    const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14);
    const shortcode = process.env.MPESA_SHORTCODE || '';
    const passkey = process.env.MPESA_PASSKEY || '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64'),
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phone,
        PartyB: shortcode,
        PhoneNumber: phone,
        CallBackURL: callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: 'PayAssure Farm payment',
      }),
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error('M-Pesa STK push failed');
    return response.json() as Promise<Record<string, unknown>>;
  }

  async stkPushQuery(checkoutRequestId: string) {
    const token = await this.getAccessToken();
    const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14);
    const shortcode = process.env.MPESA_SHORTCODE || '';
    const passkey = process.env.MPESA_PASSKEY || '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/mpesa/stkpushquery/v1/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          BusinessShortCode: shortcode,
          Password: Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64'),
          Timestamp: timestamp,
          CheckoutRequestID: checkoutRequestId,
        }),
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error('M-Pesa STK push query failed');
    return response.json() as Promise<Record<string, unknown>>;
  }

  async b2c(phone: string, amount: number, splitId: string) {
    const token = await this.getAccessToken();
    const base = `${(process.env.MPESA_CALLBACK_URL || '').replace(/\/+$/, '')}/payments/callbacks`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/mpesa/b2c/v1/paymentrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        InitiatorName: process.env.MPESA_INITIATOR_NAME,
        SecurityCredential: process.env.MPESA_INITIATOR_PASSWORD,
        CommandID: 'BusinessPayment',
        Amount: amount,
        PartyA: process.env.MPESA_SHORTCODE,
        PartyB: phone,
        Remarks: 'PayAssure Farm settlement',
        Occasion: splitId,
        QueueTimeOutURL: `${base}/b2c-timeout/${splitId}`,
        ResultURL: `${base}/b2c-result/${splitId}`,
      }),
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error('M-Pesa B2C payout failed');
    return response.json() as Promise<Record<string, unknown>>;
  }
}
