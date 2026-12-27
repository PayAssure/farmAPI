import 'reflect-metadata';
import 'dotenv/config';

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { JobsModule } from './jobs/jobs.module';
import { PartiesModule } from './parties/parties.module';
import { PaymentsModule } from './payments/payments.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: (process.env.CORS_ORIGIN || '').split(',').map((value) => value.trim()).filter(Boolean) });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));

  const config = new DocumentBuilder()
    .setTitle('PayAssure Farm API')
    .setDescription(`PayAssure Farm payment flow:\n1. Driver submits acres.\n2. Farmer pays by M-Pesa.\n3. PayAssure intercepts.\n4. NCBA holds funds.\n5. Five parties receive their share.`)
    .setVersion('1.0.0')
    .addTag('Authentication', 'User registration and login')
    .addTag('Jobs', 'Job creation and driver summaries')
    .addTag('Parties', 'Owners, drivers, tractors and farmers')
    .addTag('Payments', 'M-Pesa and payout callbacks')
    .addTag('Admin', 'Rate cards, fixed parties and reconciliation')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config, { include: [AuthModule, JobsModule, PartiesModule, PaymentsModule, AdminModule] });
  SwaggerModule.setup('api', app, document, { customSiteTitle: 'PayAssure Farm API' });

  await app.listen(Number(process.env.PORT || process.env.APP_PORT || 3000));
}

bootstrap();
