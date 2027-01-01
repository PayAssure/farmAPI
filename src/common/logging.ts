const sensitiveLogKey = /password|securitycredential|consumersecret|access.?token|passkey|authorization|clientsecret|phone|msisdn|payoutnumber|partyb|receiverpartypublicname/i;

export function serializeRedacted(value: unknown): string {
  return JSON.stringify(value, (key, nestedValue) =>
    sensitiveLogKey.test(key) ? '[REDACTED]' : nestedValue,
  ) ?? String(value);
}

export function maskPhoneNumber(phone: string): string {
  if (phone.length <= 3) return '[REDACTED]';
  return `${'*'.repeat(phone.length - 3)}${phone.slice(-3)}`;
}
