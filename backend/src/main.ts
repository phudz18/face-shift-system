import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory, Reflector } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule, ObserveInstrument } from './app.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter.js';
import { TenantInterceptor } from './common/interceptors/tenant.interceptor.js';
import { TransformInterceptor } from './common/interceptors/transform.interceptor.js';
import type { AppConfig } from './config/app.config.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });

  const configService = app.get(ConfigService);
  const reflector = app.get(Reflector);
  const appConfig = configService.get<AppConfig>('app');

  const port = appConfig?.port ?? 3000;
  const apiPrefix = appConfig?.apiPrefix ?? 'api/v1';
  const corsOrigin = appConfig?.corsOrigin ?? '*';

  app.enableShutdownHooks();
  app.useWebSocketAdapter(new IoAdapter(app));

  app.enableCors({
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((o) => o.trim()),
    credentials: true,
  });

  app.setGlobalPrefix(apiPrefix, {
    exclude: ['/'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(
    new AllExceptionsFilter(),
    new PrismaExceptionFilter(),
  );

  app.useGlobalInterceptors(
    new TenantInterceptor(),
    new TransformInterceptor(reflector),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Face Shift System API')
    .setDescription(
      'SaaS Chấm công Nhận diện Khuôn mặt & Xoay ca Linh hoạt API',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(port);
}

await bootstrap();
