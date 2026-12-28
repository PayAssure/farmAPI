import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';

export const ACCOUNT_ROLES_KEY = 'account_roles';

export const RequireAccountRoles = (...roles: UserRole[]) => SetMetadata(ACCOUNT_ROLES_KEY, roles);

@Injectable()
export class AccountRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ACCOUNT_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles?.length) return true;
    const request = context.switchToHttp().getRequest<{ user?: { role?: UserRole } }>();
    if (!request.user) throw new UnauthorizedException();
    if (!request.user.role || !requiredRoles.includes(request.user.role)) {
      throw new ForbiddenException('Administrator access is required');
    }
    return true;
  }
}
