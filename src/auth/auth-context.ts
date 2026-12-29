import type { PartyRole, UserRole } from '@prisma/client';

export interface AuthenticatedParty {
  sub: string;
  role: UserRole;
  partyId: string | null;
  partyRole: PartyRole | null;
  status: string;
  tokenVersion: number;
  jti?: string;
  type?: 'access' | 'refresh';
}
