import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser>(err: unknown, user: TUser | false, info: unknown, context: ExecutionContext): TUser {
    if (user) return user;
    const request = context.switchToHttp().getRequest<{ headers?: { authorization?: string } }>();
    const authorization = request.headers?.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_TOKEN_REQUIRED',
        message: 'Authorization bearer access token is required.',
      });
    }
    throw err instanceof Error
      ? err
      : new UnauthorizedException({
          errorCode: 'INVALID_OR_EXPIRED_ACCESS_TOKEN',
          message: 'Access token is invalid, expired, or revoked.',
        });
  }
}
