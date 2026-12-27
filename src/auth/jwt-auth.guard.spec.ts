import 'reflect-metadata';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Controller, Get, Module, Req, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import * as jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtStrategy } from './jwt.strategy';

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

@Module({
  imports: [PassportModule],
  controllers: [ProtectedController],
  providers: [JwtAuthGuard, JwtStrategy],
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

    const secret = process.env.JWT_SECRET || 'payassure-farm-dev-secret';
    const accessToken = jwt.sign({ sub: 'seeded-user', role: 'USER' }, secret, { noTimestamp: true });
    const authorized = await fetch(endpoint, { headers: { Authorization: `Bearer ${accessToken}` } });
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { sub: 'seeded-user', role: 'USER' });
  } finally {
    await app.close();
  }
});
