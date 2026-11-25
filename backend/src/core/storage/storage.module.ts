import { Global, Module } from '@nestjs/common';
import { R2StorageService, STORAGE_PROVIDER } from './r2-storage.service.js';

@Global()
@Module({
  providers: [
    R2StorageService,
    {
      provide: STORAGE_PROVIDER,
      useExisting: R2StorageService,
    },
  ],
  exports: [R2StorageService, STORAGE_PROVIDER],
})
export class StorageModule {}
