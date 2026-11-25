import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { StorageConfig } from '../../config/storage.config.js';

export const STORAGE_PROVIDER = Symbol('STORAGE_PROVIDER');

export interface UploadObjectInput {
  key: string;
  body: Buffer | Uint8Array | string;
  contentType: string;
}

export interface IStorageProvider {
  uploadObject(input: UploadObjectInput): Promise<string>;
  getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  getPresignedDownloadUrl(
    key: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  deleteObject(key: string): Promise<void>;
}

@Injectable()
export class R2StorageService implements IStorageProvider {
  private readonly logger = new Logger(R2StorageService.name);
  private readonly client: S3Client | null;
  private readonly bucketName: string;
  private readonly publicDomain: string;

  constructor(private readonly configService: ConfigService) {
    const config = this.configService.get<StorageConfig>('storage');
    this.bucketName = config?.bucketName ?? 'face-shift-storage';
    this.publicDomain = (config?.publicDomain ?? '').replace(/\/+$/, '');

    if (config?.endpoint && config.accessKeyId && config.secretAccessKey) {
      this.client = new S3Client({
        region: 'auto',
        endpoint: config.endpoint,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      });
    } else {
      this.client = null;
      this.logger.warn(
        'Cloudflare R2 credentials are incomplete; storage operations will fail until configured',
      );
    }
  }

  private getClient(): S3Client {
    if (!this.client) {
      throw new Error('Cloudflare R2 client is not configured');
    }
    return this.client;
  }

  async uploadObject(input: UploadObjectInput): Promise<string> {
    const client = this.getClient();
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
      }),
    );

    return this.publicDomain ? `${this.publicDomain}/${input.key}` : input.key;
  }

  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    const client = this.getClient();
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
  }

  async getPresignedDownloadUrl(
    key: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    const client = this.getClient();
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: key,
    });
    return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
  }

  async deleteObject(key: string): Promise<void> {
    const client = this.getClient();
    await client.send(
      new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      }),
    );
  }
}
