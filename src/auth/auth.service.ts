import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PartyRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { PrismaService } from '../common/prisma.service';
import { EmailService } from './email.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(private prisma: PrismaService, private jwt: JwtService, private email: EmailService) {}

  async register(username: string, email: string, password: string) {
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await this.prisma.user.create({ data: { username, email, passwordHash } });
    return { id: user.id, username: user.username, email: user.email, role: user.role };
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email }, include: { party: true } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) throw new UnauthorizedException('Invalid credentials');
    if (!user.isActive) throw new ForbiddenException('Account is inactive');

    const party = user.party;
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
    const expiresIn = 60 * 60;

    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      role: user.role,
      partyId: user.partyId,
      partyRole: party?.role ?? null,
      status,
      tokenVersion: user.refreshTokenVersion,
    });

    return {
      accessToken,
      expiresIn,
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

  async getProfile(userId: string, tokenPartyId: string | null, tokenPartyRole: PartyRole | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        mustChangePassword: true,
        partyId: true,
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
      payoutNumber: party.mpesaPayoutNumber,
      mustChangePassword: user.mustChangePassword,
    };
  }

  async logout(userId: string, tokenVersion: number) {
    const result = await this.prisma.user.updateMany({
      where: { id: userId, refreshTokenVersion: tokenVersion },
      data: { refreshTokenVersion: { increment: 1 } },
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
      await transaction.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
    });

    return { message: 'Password reset successfully. Please log in with your new password.' };
  }
}
