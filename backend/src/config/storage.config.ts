import { registerAs } from '@nestjs/config';

export interface StorageConfig {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicDomain: string;
  endpoint: string;
}

export default registerAs('storage', (): StorageConfig => {
  const accountId = process.env.R2_ACCOUNT_ID ?? '';
  return {
    accountId,
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
    bucketName: process.env.R2_BUCKET_NAME ?? 'face-shift-storage',
    publicDomain: process.env.R2_PUBLIC_DOMAIN ?? '',
    endpoint: accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '',
  };
});

