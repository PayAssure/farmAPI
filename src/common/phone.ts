import { BadRequestException } from '@nestjs/common';

export function normalizeKenyanPhone(input: string, fieldName = 'Phone'): string {
  if (typeof input !== 'string') throw new BadRequestException(`${fieldName} must be a Kenyan phone number`);
  const cleaned = input.trim().replace(/[\s()-]/g, '');
  let normalized: string;
  if (cleaned.startsWith('+254')) normalized = `254${cleaned.slice(4)}`;
  else if (cleaned.startsWith('254')) normalized = cleaned;
  else if (cleaned.startsWith('0')) normalized = `254${cleaned.slice(1)}`;
  else if (/^[71]\d{8}$/.test(cleaned)) normalized = `254${cleaned}`;
  else normalized = cleaned;
  if (!/^254\d{9}$/.test(normalized)) {
    throw new BadRequestException(`${fieldName} must be a Kenyan number in 254XXXXXXXXX, 07XXXXXXXX, or +254XXXXXXXXX format`);
  }
  return normalized;
}
