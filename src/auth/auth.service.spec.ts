import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { EmailService } from './email.service';
import { PrismaService } from '../common/prisma.service';

interface UserUpdateData {
  passwordHash: string;
  mustChangePassword: boolean;
  refreshTokenVersion: { increment: number };
}

interface ResetTokenCreateData {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

interface ResetPasswordUpdateData {
  passwordHash: string;
  mustChangePassword: boolean;
  refreshTokenVersion: { increment: number };
}

interface AttemptUpdateData {
  attempts: { increment: number };
  usedAt?: Date;
}

test('password change verifies the current password, hashes the new one and revokes sessions', async () => {
  let passwordHash = await bcrypt.hash('CurrentPass123!', 4);
  let updatedData: UserUpdateData | undefined;
  const prisma = {
    user: {
      findUnique: async () => ({ passwordHash }),
      update: async (args: { data: UserUpdateData }) => {
        updatedData = args.data;
        passwordHash = args.data.passwordHash;
      },
    },
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  const result = await service.changePassword('user-1', 'CurrentPass123!', 'NewStrongPass123!');

  assert.equal(result.message, 'Password changed successfully. Please log in again.');
  assert.equal(await bcrypt.compare('NewStrongPass123!', passwordHash), true);
  assert.deepEqual(updatedData, {
    passwordHash,
    mustChangePassword: false,
    refreshTokenVersion: { increment: 1 },
  });
});

test('logout increments the account token version and rejects a stale session version', async () => {
  let tokenVersion = 3;
  const prisma = {
    user: {
      updateMany: async (args: { where: { id: string; refreshTokenVersion: number }; data: { refreshTokenVersion: { increment: number } } }) => {
        if (args.where.refreshTokenVersion !== tokenVersion) return { count: 0 };
        tokenVersion += args.data.refreshTokenVersion.increment;
        return { count: 1 };
      },
    },
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  assert.deepEqual(await service.logout('user-1', 3), { message: 'Logged out successfully' });
  assert.equal(tokenVersion, 4);
  await assert.rejects(() => service.logout('user-1', 3), { status: 401 });
});

test('forgot password emails a hashed, expiring OTP and uses a generic response', async () => {
  let createdToken: ResetTokenCreateData | undefined;
  let emailedOtp = '';
  const transaction = {
    passwordResetToken: {
      updateMany: async () => ({ count: 0 }),
      create: async (args: { data: ResetTokenCreateData }) => {
        createdToken = args.data;
        return { id: 'reset-token-1', ...args.data };
      },
    },
  };
  const prisma = {
    user: {
      findUnique: async () => ({ id: 'user-1', email: 'user@example.com', isActive: true }),
    },
    passwordResetToken: { findFirst: async () => null },
    $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
  } as unknown as PrismaService;
  const email = {
    isConfigured: true,
    sendPasswordResetOtp: async (_address: string, otp: string) => { emailedOtp = otp; },
  } as unknown as EmailService;
  const service = new AuthService(prisma, {} as never, email);

  const response = await service.requestPasswordReset('user@example.com');

  assert.deepEqual(response, { message: 'If the account exists, a password reset code has been sent.' });
  assert.match(emailedOtp, /^\d{6}$/);
  assert.ok(createdToken);
  assert.equal(await bcrypt.compare(emailedOtp, createdToken!.tokenHash), true);
  assert.ok(createdToken!.expiresAt.getTime() > Date.now());
});

test('password reset consumes a valid OTP and invalidates existing sessions', async () => {
  const tokenHash = await bcrypt.hash('123456', 4);
  let userUpdate: ResetPasswordUpdateData | undefined;
  let tokenUpdates = 0;
  const transaction = {
    passwordResetToken: {
      updateMany: async () => {
        tokenUpdates += 1;
        return { count: tokenUpdates === 1 ? 1 : 0 };
      },
    },
    user: {
      update: async (args: { data: ResetPasswordUpdateData }) => { userUpdate = args.data; },
    },
  };
  const prisma = {
    user: { findUnique: async () => ({ id: 'user-1', isActive: true }) },
    passwordResetToken: {
      findFirst: async () => ({ id: 'reset-token-1', tokenHash, attempts: 0 }),
    },
    $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  const response = await service.resetPassword('user@example.com', '123456', 'NewStrongPass123!');

  assert.deepEqual(response, { message: 'Password reset successfully. Please log in with your new password.' });
  assert.equal(tokenUpdates, 2);
  assert.equal(await bcrypt.compare('NewStrongPass123!', userUpdate!.passwordHash), true);
  assert.equal(userUpdate!.mustChangePassword, false);
  assert.deepEqual(userUpdate!.refreshTokenVersion, { increment: 1 });
});

test('forgot password returns the generic response for an unknown email without sending mail', async () => {
  let emailSent = false;
  const prisma = {
    user: { findUnique: async () => null },
  } as unknown as PrismaService;
  const email = {
    isConfigured: true,
    sendPasswordResetOtp: async () => { emailSent = true; },
  } as unknown as EmailService;
  const service = new AuthService(prisma, {} as never, email);

  assert.deepEqual(await service.requestPasswordReset('unknown@example.com'), {
    message: 'If the account exists, a password reset code has been sent.',
  });
  assert.equal(emailSent, false);
});

test('forgot password fails explicitly when SMTP is not configured', async () => {
  const prisma = {
    user: { findUnique: async () => { throw new Error('Should not query users without mail configuration'); } },
  } as unknown as PrismaService;
  const email = { isConfigured: false } as unknown as EmailService;
  const service = new AuthService(prisma, {} as never, email);

  await assert.rejects(
    () => service.requestPasswordReset('user@example.com'),
    { status: 503 },
  );
});

test('the fifth invalid OTP attempt consumes the reset code', async () => {
  const tokenHash = await bcrypt.hash('123456', 4);
  let attemptUpdate: AttemptUpdateData | undefined;
  const prisma = {
    user: { findUnique: async () => ({ id: 'user-1', isActive: true }) },
    passwordResetToken: {
      findFirst: async () => ({ id: 'reset-token-1', tokenHash, attempts: 4 }),
      updateMany: async (args: { data: AttemptUpdateData }) => {
        attemptUpdate = args.data;
        return { count: 1 };
      },
    },
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  await assert.rejects(
    () => service.resetPassword('user@example.com', '654321', 'NewStrongPass123!'),
    { status: 401 },
  );
  assert.equal(attemptUpdate?.attempts.increment, 1);
  assert.ok(attemptUpdate?.usedAt);
});

test('profile returns safe authenticated owner and Party data', async () => {
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 'user_owner_seed',
        username: 'demo-owner',
        email: 'owner@payassure.farm',
        mustChangePassword: false,
        partyId: 'party_owner_seed_1',
        party: {
          id: 'party_owner_seed_1',
          role: 'TRACTOR_OWNER',
          name: 'Demo Tractor Owner 1',
          phone: '254700000021',
          mpesaPayoutNumber: '254700000021',
          nationalIdNumber: 'SEED-OWNER-1',
          status: 'ACTIVE',
          approvalStatus: 'APPROVED',
        },
      }),
    },
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  const profile = await service.getProfile('user_owner_seed', 'party_owner_seed_1', 'TRACTOR_OWNER');

  assert.deepEqual(profile, {
    id: 'user_owner_seed',
    username: 'demo-owner',
    email: 'owner@payassure.farm',
    name: 'Demo Tractor Owner 1',
    role: 'TRACTOR_OWNER',
    status: 'ACTIVE',
    partyId: 'party_owner_seed_1',
    ownerStatus: 'APPROVED',
    home: 'owner',
    phone: '254700000021',
    nationalId: 'SEED-OWNER-1',
    payoutNumber: '254700000021',
    mustChangePassword: false,
  });
  assert.equal('passwordHash' in profile, false);
});

test('profile rejects non-party accounts and mismatched Party claims', async () => {
  const baseUser = {
    id: 'user-1',
    username: 'user',
    email: 'user@example.com',
    mustChangePassword: false,
    partyId: 'party-1',
    party: {
      id: 'party-1',
      role: 'DRIVER',
      name: 'Driver',
      phone: '254700000001',
      mpesaPayoutNumber: '254700000001',
      nationalIdNumber: null,
      status: 'ACTIVE',
      approvalStatus: 'APPROVED',
    },
  };
  const prisma = {
    user: { findUnique: async () => baseUser },
  } as unknown as PrismaService;
  const service = new AuthService(prisma, {} as never, {} as never);

  await assert.rejects(
    () => service.getProfile('user-1', 'other-party', 'DRIVER'),
    { status: 404 },
  );
  await assert.rejects(
    () => service.getProfile('user-1', 'party-1', null),
    { status: 404 },
  );

  const noPartyPrisma = {
    user: {
      findUnique: async () => ({ ...baseUser, partyId: null, party: null }),
    },
  } as unknown as PrismaService;
  const noPartyService = new AuthService(noPartyPrisma, {} as never, {} as never);
  await assert.rejects(
    () => noPartyService.getProfile('user-1', null, null),
    { status: 403 },
  );
});
