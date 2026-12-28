import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PartyRole } from '@prisma/client';
import { PARTY_ROLES_KEY } from './party-roles.decorator';

interface AuthenticatedRequest {
  user?: { partyRole?: PartyRole | null };
}

@Injectable()
export class PartyRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<PartyRole[]>(PARTY_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles?.length) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) throw new UnauthorizedException();
    if (!request.user.partyRole || !requiredRoles.includes(request.user.partyRole)) {
      throw new ForbiddenException('This account role is not allowed to access this resource');
    }
    return true;
  }
}
