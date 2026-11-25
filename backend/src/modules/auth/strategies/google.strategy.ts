import { createPublicKey, type JsonWebKey, verify } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BusinessException,
  ErrorCode,
} from '../../../common/constants/error-codes.constant.js';
import type { GoogleConfig } from '../../../config/google.config.js';

export interface VerifiedGoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
}

interface GoogleJwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface GoogleJwtClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  exp?: number;
}

interface GoogleJwksResponse {
  keys?: Array<JsonWebKey & { kid?: string }>;
}

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;

@Injectable()
export class GoogleStrategy {
  private readonly logger = new Logger(GoogleStrategy.name);
  private cachedKeys = new Map<string, JsonWebKey>();
  private cacheExpiresAt = 0;

  constructor(private readonly configService: ConfigService) {}

  async verifyIdToken(idToken: string): Promise<VerifiedGoogleProfile> {
    const googleConfig = this.configService.get<GoogleConfig>('google');
    const clientId = googleConfig?.clientId?.trim();

    if (!clientId) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Tính năng đăng nhập Google chưa được cấu hình trên hệ thống.',
      );
    }

    const segments = idToken.split('.');
    if (segments.length !== 3) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Google ID Token không đúng định dạng.',
      );
    }

    const [encodedHeader, encodedPayload, encodedSignature] = segments as [
      string,
      string,
      string,
    ];

    let header: GoogleJwtHeader;
    let claims: GoogleJwtClaims;
    try {
      header = JSON.parse(
        Buffer.from(encodedHeader, 'base64url').toString('utf8'),
      ) as GoogleJwtHeader;
      claims = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as GoogleJwtClaims;
    } catch {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Không thể giải mã Google ID Token.',
      );
    }

    if (header.alg !== 'RS256' || !header.kid) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Thuật toán ký Google ID Token không hợp lệ.',
      );
    }

    const jwk = await this.getGooglePublicKey(header.kid);
    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`);
    const signature = Buffer.from(encodedSignature, 'base64url');

    let isSignatureValid = false;
    try {
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      isSignatureValid = verify('RSA-SHA256', signingInput, publicKey, signature);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Google ID Token signature check error: ${msg}`);
    }

    if (!isSignatureValid) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Chữ ký Google ID Token không hợp lệ.',
      );
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!claims.exp || claims.exp <= nowSeconds) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Google ID Token đã hết hạn.',
      );
    }

    if (!claims.iss || !GOOGLE_ISSUERS.has(claims.iss)) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Nguồn phát hành Google ID Token không hợp lệ.',
      );
    }

    const audiences = Array.isArray(claims.aud)
      ? claims.aud
      : claims.aud
        ? [claims.aud]
        : [];
    if (!audiences.includes(clientId)) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Google ID Token không khớp với ứng dụng hiện tại.',
      );
    }

    const emailVerified =
      claims.email_verified === true || claims.email_verified === 'true';
    if (!claims.sub || !claims.email || !emailVerified) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Tài khoản Google chưa xác minh email hợp lệ.',
      );
    }

    return {
      sub: claims.sub,
      email: claims.email.trim().toLowerCase(),
      emailVerified: true,
    };
  }

  private async getGooglePublicKey(kid: string): Promise<JsonWebKey> {
    const now = Date.now();
    if (now < this.cacheExpiresAt && this.cachedKeys.has(kid)) {
      return this.cachedKeys.get(kid)!;
    }

    try {
      const response = await fetch(GOOGLE_JWKS_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as GoogleJwksResponse;
      const nextKeys = new Map<string, JsonWebKey>();
      for (const key of data.keys ?? []) {
        if (key.kid) {
          nextKeys.set(key.kid, key);
        }
      }
      this.cachedKeys = nextKeys;
      this.cacheExpiresAt = now + JWKS_CACHE_TTL_MS;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Failed to fetch Google JWKS: ${msg}`);
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Không thể xác minh chứng chỉ Google tại thời điểm này.',
      );
    }

    const matchedKey = this.cachedKeys.get(kid);
    if (!matchedKey) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Không tìm thấy khóa công khai tương ứng cho Google ID Token.',
      );
    }

    return matchedKey;
  }
}
