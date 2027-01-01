import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../common/prisma.service';
import { PartiesController } from './parties.controller';
import { FarmReadService } from './farm-read.service';
import { PublicSaccosController } from './public-saccos.controller';

test('GET /parties/saccos is public and returns only SACCO IDs and names', async () => {
  let query: unknown;
  const prisma = {
    party: {
      findMany: async (args: unknown) => {
        query = args;
        return [{ id: 'sacco-1', name: 'Example SACCO' }];
      },
    },
  };

  @Module({
    controllers: [PublicSaccosController, PartiesController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: FarmReadService, useValue: {} },
    ],
  })
  class TestModule {}

  const app = await NestFactory.create(TestModule, { logger: false });
  await app.listen(0);

  try {
    const address = app.getHttpServer().address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port');

    const response = await fetch(`http://127.0.0.1:${address.port}/parties/saccos`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{ id: 'sacco-1', name: 'Example SACCO' }]);
    assert.deepEqual(query, {
      where: { role: 'SACCO' },
      select: { id: true, name: true },
    });
  } finally {
    await app.close();
  }
});
