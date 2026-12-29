import 'reflect-metadata';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Controller, Get, Module, Req, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { PartyRole } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RequirePartyRoles } from './party-roles.decorator';
import { PartyRolesGuard } from './party-roles.guard';
import { JwtStrategy } from './jwt.strategy';
import { PrismaService } from '../common/prisma.service';

interface AuthenticatedRequest extends Request {
  user: { sub: string; role: string };
}

@Controller('protected')
@UseGuards(JwtAuthGuard)
class ProtectedController {
  @Get()
  get(@Req() request: AuthenticatedRequest) {
    return request.user;
  }
}

@Controller('sacco')
@UseGuards(JwtAuthGuard, PartyRolesGuard)
@RequirePartyRoles(PartyRole.SACCO)
class SaccoController {
  @Get()
  get() {
    return { allowed: true };
  }
}

@Module({
  imports: [PassportModule],
  controllers: [ProtectedController, SaccoController],
  providers: [
    JwtAuthGuard,
    PartyRolesGuard,
    JwtStrategy,
    {
      provide: PrismaService,
      useValue: { user: { findUnique: async () => ({ isActive: true, refreshTokenVersion: 0 }) } },
    },
  ],
})
class JwtGuardTestModule {}

test('JWT guard rejects missing tokens and accepts valid bearer tokens', async () => {
  const app = await NestFactory.create(JwtGuardTestModule, { logger: false });
  await app.listen(0);

  try {
    const address = app.getHttpServer().address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port');
    const endpoint = `http://127.0.0.1:${address.port}/protected`;
    const unauthorized = await fetch(endpoint);
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(await unauthorized.json(), {
      errorCode: 'AUTH_TOKEN_REQUIRED',
      message: 'Authorization bearer access token is required.',
    });

    const secret = process.env.JWT_SECRET || 'payassure-farm-dev-secret';
    const accessToken = jwt.sign({ sub: 'seeded-user', role: 'USER', tokenVersion: 0 }, secret, { noTimestamp: true });
    const authorized = await fetch(endpoint, { headers: { Authorization: `Bearer ${accessToken}` } });
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { sub: 'seeded-user', role: 'USER', tokenVersion: 0 });

    const saccoEndpoint = `http://127.0.0.1:${address.port}/sacco`;
    const driverToken = jwt.sign(
      { sub: 'driver-user', role: 'USER', partyId: 'party_driver_seed_1', partyRole: 'DRIVER', tokenVersion: 0 },
      secret,
      { noTimestamp: true },
    );
    const forbidden = await fetch(saccoEndpoint, { headers: { Authorization: `Bearer ${driverToken}` } });
    assert.equal(forbidden.status, 403);

    const saccoToken = jwt.sign(
      { sub: 'sacco-user', role: 'USER', partyId: 'party_sacco_seed', partyRole: 'SACCO', tokenVersion: 0 },
      secret,
      { noTimestamp: true },
    );
    const allowed = await fetch(saccoEndpoint, { headers: { Authorization: `Bearer ${saccoToken}` } });
    assert.equal(allowed.status, 200);

    const revokedToken = jwt.sign({ sub: 'seeded-user', role: 'USER', tokenVersion: 1 }, secret, { noTimestamp: true });
    const revoked = await fetch(endpoint, { headers: { Authorization: `Bearer ${revokedToken}` } });
    assert.equal(revoked.status, 401);
  } finally {
    await app.close();
  }
});
