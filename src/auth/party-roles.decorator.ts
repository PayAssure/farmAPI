import { SetMetadata } from '@nestjs/common';
import { PartyRole } from '@prisma/client';

export const PARTY_ROLES_KEY = 'party-roles';

export const RequirePartyRoles = (...roles: PartyRole[]) => SetMetadata(PARTY_ROLES_KEY, roles);
