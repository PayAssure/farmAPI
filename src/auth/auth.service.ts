import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PartyRole, Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomInt, randomUUID } from 'crypto';
import { PrismaService } from '../common/prisma.service';
import { EmailService } from './email.service';
import { normalizeKenyanPhone } from '../common/phone';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessTokenSeconds = 10 * 60;
  private readonly refreshTokenSeconds = 30 * 60;

  constructor(private prisma: PrismaService, private jwt: JwtService, private email: EmailService) {}

  async register(username: string, email: string, password: string, payoutNumber?: string) {
    const passwordHash = await bcrypt.hash(password, 10);
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedPayout = payoutNumber ? normalizeKenyanPhone(payoutNumber, 'Payout number') : undefined;
    let user;
    try {
      user = await this.prisma.user.create({ data: { username, email: normalizedEmail, passwordHash, payoutNumber: normalizedPayout } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const target = error.meta?.target;
        const fields = (Array.isArray(target) ? target : [target]).map((field) => String(field ?? '').toLowerCase());
        if (fields.some((field) => field.includes('email'))) {
          throw new ConflictException({
            errorCode: 'EMAIL_ALREADY_REGISTERED',
            message: 'An account with this email already exists.',
          });
        }
        if (fields.some((field) => field.includes('username'))) {
          throw new ConflictException({
            errorCode: 'USERNAME_ALREADY_REGISTERED',
            message: 'An account with this username already exists.',
          });
        }
      }
      throw error;
    }
    return { id: user.id, username: user.username, email: user.email, role: user.role, payoutNumber: user.payoutNumber };
  }

  async login(email: string, password: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail }, include: { party: true } });
    if (!user) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_EMAIL',
        message: 'Email address is invalid or not registered.',
      });
    }
    if (user.mustChangePassword) {
      const resetToken = await this.prisma.passwordResetToken.findFirst({
        where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      if (
        !resetToken ||
        !(await bcrypt.compare(password, resetToken.tokenHash))
      ) {
        throw new UnauthorizedException({
          errorCode: 'WRONG_FIRST_LOGIN_TOKEN',
          message: 'The first-login token is invalid or expired.',
        });
      }
      await this.prisma.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { usedAt: new Date() },
      });
    } else if (!(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException({
        errorCode: 'WRONG_PASSWORD',
        message: 'Password is incorrect.',
      });
    }
    if (!user.isActive) {
      throw new ForbiddenException({
        errorCode: 'ACCOUNT_INACTIVE',
        message: 'Account is inactive.',
      });
    }

    const party = user.party;
    if (party && (party.status === 'SUSPENDED' || party.approvalStatus === 'REJECTED')) {
      throw new ForbiddenException({
        errorCode: 'ACCOUNT_DISABLED',
        message: 'Account is disabled.',
      });
    }
    const status = !party
      ? 'ACTIVE'
      : party.approvalStatus === 'REJECTED'
        ? 'REJECTED'
        : party.status;
    const ownerStatus = party?.role === 'TRACTOR_OWNER'
      ? party.status === 'SUSPENDED' && party.approvalStatus !== 'REJECTED'
        ? 'SUSPENDED'
        : party.approvalStatus
      : null;
    const home = !party
      ? 'not_allowed'
      : party.role === 'SACCO'
        ? status === 'ACTIVE'
          ? 'sacco'
          : 'not_allowed'
        : party.role === 'DRIVER'
          ? status === 'ACTIVE'
            ? 'driver'
            : 'not_allowed'
          : status === 'ACTIVE' && ownerStatus === 'APPROVED'
            ? 'owner'
            : ownerStatus === 'PENDING'
              ? 'pending'
              : 'not_allowed';
    const tokens = await this.createTokenPair(user.id, user.role, party?.role ?? null, user.partyId, status, user.refreshTokenVersion);
    await this.prisma.refreshSession.create({
      data: {
        userId: user.id,
        jti: tokens.refreshJti,
        tokenHash: this.hashToken(tokens.refreshToken),
        expiresAt: new Date(Date.now() + this.refreshTokenSeconds * 1000),
      },
    });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: this.accessTokenSeconds,
      refreshExpiresIn: this.refreshTokenSeconds,
      mustChangePassword: user.mustChangePassword,
      user: {
        id: user.id,
        name: party?.name ?? user.username,
        role: party?.role ?? user.role,
        status,
        partyId: user.partyId,
        ownerStatus,
        home,
      },
    };
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private async createTokenPair(
    userId: string,
    role: string,
    partyRole: PartyRole | null,
    partyId: string | null,
    status: string,
    tokenVersion: number,
  ) {
    const accessJti = randomUUID();
    const refreshJti = randomUUID();
    const accessToken = await this.jwt.signAsync(
      {
        sub: userId,
        role,
        partyId,
        partyRole,
        status,
        tokenVersion,
        jti: accessJti,
        type: 'access',
      },
      { expiresIn: this.accessTokenSeconds },
    );
    const refreshToken = await this.jwt.signAsync(
      {
        sub: userId,
        role,
        partyId,
        partyRole,
        status,
        tokenVersion,
        jti: refreshJti,
        type: 'refresh',
      },
      { expiresIn: this.refreshTokenSeconds },
    );
    return { accessToken, refreshToken, accessJti, refreshJti };
  }

  async refresh(refreshToken: string) {
    let payload: {
      sub: string;
      role: string;
      partyId: string | null;
      partyRole: PartyRole | null;
      status: string;
      tokenVersion: number;
      jti: string;
      type: 'refresh';
    };
    try {
      payload = await this.jwt.verifyAsync(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.type !== 'refresh') throw new UnauthorizedException('Invalid or expired refresh token');

    const now = new Date();
    const tokenHash = this.hashToken(refreshToken);
    const session = await this.prisma.refreshSession.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            isActive: true,
            refreshTokenVersion: true,
            party: { select: { status: true, approvalStatus: true } },
          },
        },
      },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= now ||
      session.jti !== payload.jti ||
      session.userId !== payload.sub ||
      !session.user.isActive ||
      session.user.refreshTokenVersion !== payload.tokenVersion
    ) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (
      session.user.party &&
      (session.user.party.status === 'SUSPENDED' || session.user.party.approvalStatus === 'REJECTED')
    ) {
      throw new ForbiddenException('Account is disabled');
    }
    const blacklisted = await this.prisma.blacklistedToken.findUnique({
      where: { jti: payload.jti },
      select: { jti: true },
    });
    if (blacklisted) throw new UnauthorizedException('Invalid or expired refresh token');

    const tokens = await this.createTokenPair(
      payload.sub,
      payload.role,
      payload.partyRole,
      payload.partyId,
      payload.status,
      payload.tokenVersion,
    );
    await this.prisma.$transaction(async (transaction) => {
      await transaction.refreshSession.update({
        where: { id: session.id },
        data: { revokedAt: now },
      });
      await transaction.blacklistedToken.create({
        data: { jti: payload.jti, expiresAt: session.expiresAt },
      });
      await transaction.refreshSession.create({
        data: {
          userId: payload.sub,
          jti: tokens.refreshJti,
          tokenHash: this.hashToken(tokens.refreshToken),
          expiresAt: new Date(Date.now() + this.refreshTokenSeconds * 1000),
        },
      });
    });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: this.accessTokenSeconds,
      refreshExpiresIn: this.refreshTokenSeconds,
    };
  }

  async getProfile(userId: string, tokenPartyId: string | null, tokenPartyRole: PartyRole | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        mustChangePassword: true,
        partyId: true,
        payoutNumber: true,
        party: {
          select: {
            id: true,
            role: true,
            name: true,
            phone: true,
            mpesaPayoutNumber: true,
            nationalIdNumber: true,
            status: true,
            approvalStatus: true,
          },
        },
      },
    });
    if (!user) throw new UnauthorizedException();
    if (user.partyId !== tokenPartyId) throw new NotFoundException('Party profile not found');
    if (!user.party) throw new ForbiddenException('This account role cannot access a Party profile');
    if (user.party.id !== tokenPartyId || user.party.role !== tokenPartyRole) {
      throw new NotFoundException('Party profile not found');
    }

    const party = user.party;
    const profileRoles: PartyRole[] = [PartyRole.SACCO, PartyRole.TRACTOR_OWNER, PartyRole.DRIVER];
    if (!profileRoles.includes(party.role)) {
      throw new ForbiddenException('This account role cannot access a Party profile');
    }
    const status = party.approvalStatus === 'REJECTED' ? 'REJECTED' : party.status;
    const ownerStatus = party.role === PartyRole.TRACTOR_OWNER
      ? party.status === 'SUSPENDED' && party.approvalStatus !== 'REJECTED'
        ? 'SUSPENDED'
        : party.approvalStatus
      : null;
    const home = party.role === PartyRole.SACCO
      ? status === 'ACTIVE' ? 'sacco' : 'not_allowed'
      : party.role === PartyRole.DRIVER
        ? status === 'ACTIVE' ? 'driver' : 'not_allowed'
        : status === 'ACTIVE' && ownerStatus === 'APPROVED'
          ? 'owner'
          : ownerStatus === 'PENDING'
            ? 'pending'
            : 'not_allowed';

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      name: party.name,
      role: party.role,
      status,
      partyId: party.id,
      ownerStatus,
      home,
      phone: party.phone,
      nationalId: party.nationalIdNumber,
      payoutNumber: user.payoutNumber ?? party.mpesaPayoutNumber,
      mustChangePassword: user.mustChangePassword,
    };
  }

  async logout(userId: string, tokenVersion: number, accessJti?: string, refreshToken?: string) {
    let refreshJti: string | undefined;
    if (refreshToken) {
      try {
        const payload = await this.jwt.verifyAsync(refreshToken);
        if (
          payload.type === 'refresh' &&
          payload.sub === userId &&
          payload.tokenVersion === tokenVersion &&
          typeof payload.jti === 'string'
        ) {
          refreshJti = payload.jti;
        }
      } catch {
        refreshJti = undefined;
      }
    }

    const now = new Date();
    const refreshExpiry = new Date(now.getTime() + this.refreshTokenSeconds * 1000);
    const result = await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.user.updateMany({
        where: { id: userId, refreshTokenVersion: tokenVersion },
        data: { refreshTokenVersion: { increment: 1 } },
      });
      if (updated.count !== 1) return updated;

      const sessions = await transaction.refreshSession.findMany({
        where: { userId, revokedAt: null },
        select: { jti: true, expiresAt: true },
      });
      await transaction.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });

      const jtis = new Map<string, Date>();
      if (accessJti) jtis.set(accessJti, refreshExpiry);
      if (refreshJti) jtis.set(refreshJti, refreshExpiry);
      for (const session of sessions) jtis.set(session.jti, session.expiresAt);
      for (const [jti, expiresAt] of jtis) {
        await transaction.blacklistedToken.upsert({
          where: { jti },
          create: { jti, expiresAt },
          update: { expiresAt },
        });
      }
      return updated;
    });
    if (result.count !== 1) throw new UnauthorizedException('Session is no longer valid');
    return { message: 'Logged out successfully' };
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      throw new BadRequestException('New password must be different from the current password');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: await bcrypt.hash(newPassword, 10),
        mustChangePassword: false,
        refreshTokenVersion: { increment: 1 },
      },
    });
    await this.prisma.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { message: 'Password changed successfully. Please log in again.' };
  }

  async requestPasswordReset(email: string) {
    if (!this.email.isConfigured) {
      throw new ServiceUnavailableException('Password reset email is not configured');
    }

    const accepted = { message: 'If the account exists, a password reset code has been sent.' };
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) return accepted;

    const now = new Date();
    const cooldownThreshold = new Date(now.getTime() - 60_000);
    const recentToken = await this.prisma.passwordResetToken.findFirst({
      where: { userId: user.id, usedAt: null, createdAt: { gt: cooldownThreshold } },
      select: { id: true },
    });
    if (recentToken) return accepted;

    const otp = randomInt(100_000, 1_000_000).toString();
    const tokenHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(now.getTime() + 10 * 60_000);
    const resetToken = await this.prisma.$transaction(async (transaction) => {
      await transaction.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
      return transaction.passwordResetToken.create({
        data: { userId: user.id, tokenHash, expiresAt },
      });
    });

    try {
      await this.email.sendPasswordResetOtp(user.email, otp);
    } catch {
      await this.prisma.passwordResetToken.updateMany({
        where: { id: resetToken.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      this.logger.error('Failed to deliver a password reset OTP');
      throw new ServiceUnavailableException('Unable to send the password reset code. Try again later.');
    }

    return accepted;
  }

  async resetPassword(email: string, otp: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) throw new UnauthorizedException('Invalid or expired reset code');

    const now = new Date();
    const resetToken = await this.prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        usedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: 5 },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!resetToken) throw new UnauthorizedException('Invalid or expired reset code');

    if (!(await bcrypt.compare(otp, resetToken.tokenHash))) {
      const nextAttempts = resetToken.attempts + 1;
      await this.prisma.passwordResetToken.updateMany({
        where: {
          id: resetToken.id,
          usedAt: null,
          attempts: resetToken.attempts,
          expiresAt: { gt: now },
        },
        data: {
          attempts: { increment: 1 },
          ...(nextAttempts >= 5 ? { usedAt: now } : {}),
        },
      });
      throw new UnauthorizedException('Invalid or expired reset code');
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.$transaction(async (transaction) => {
      const consumed = await transaction.passwordResetToken.updateMany({
        where: {
          id: resetToken.id,
          usedAt: null,
          attempts: resetToken.attempts,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      if (consumed.count !== 1) throw new UnauthorizedException('Invalid or expired reset code');

      await transaction.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          refreshTokenVersion: { increment: 1 },
        },
      });
      await transaction.refreshSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await transaction.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
    });

    return { message: 'Password reset successfully. Please log in with your new password.' };
  }
}
