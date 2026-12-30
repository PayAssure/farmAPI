import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../common/prisma.service';

interface JwtPayload {
  sub: string;
  role: string;
  partyId?: string | null;
  partyRole?: string | null;
  status?: string;
  tokenVersion: number;
  jti?: string;
  type?: 'access' | 'refresh';
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET || 'payassure-farm-dev-secret',
    });
  }

  async validate(payload: JwtPayload) {
    if (payload.type === 'refresh') {
      throw new UnauthorizedException('Refresh tokens cannot access protected resources');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        isActive: true,
        refreshTokenVersion: true,
        partyId: true,
        party: { select: { status: true, approvalStatus: true } },
      },
    });
    if (!user) {
      throw new UnauthorizedException('Invalid or revoked access token');
    }
    if (!user.isActive) throw new ForbiddenException('Account is inactive');
    if (
      user.party &&
      (user.party.status === 'SUSPENDED' || user.party.approvalStatus === 'REJECTED')
    ) {
      throw new ForbiddenException('Account is disabled');
    }
    if (payload.tokenVersion !== user.refreshTokenVersion) {
      throw new UnauthorizedException('Invalid or revoked access token');
    }
    if (payload.jti) {
      const blacklisted = await this.prisma.blacklistedToken.findUnique({
        where: { jti: payload.jti },
        select: { jti: true },
      });
      if (blacklisted) throw new UnauthorizedException('Invalid or revoked access token');
    }
    return payload;
  }
}
