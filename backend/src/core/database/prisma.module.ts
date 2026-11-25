import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { VectorHelper } from './vector.helper.js';

@Global()
@Module({
  providers: [PrismaService, VectorHelper],
  exports: [PrismaService, VectorHelper],
})
export class PrismaModule {}
