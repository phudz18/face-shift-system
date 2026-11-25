import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import {
  BusinessException,
  ErrorCode,
} from '../../../common/constants/error-codes.constant.js';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator.js';
import type { JwtConfig } from '../../../config/jwt.config.js';
import {
  AuthService,
  type AccessTokenPayload,
} from '../auth.service.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly authService: AuthService,
  ) {
    const jwtConfig = configService.get<JwtConfig>('jwt');
    const secret =
      jwtConfig?.accessSecret || process.env.JWT_ACCESS_SECRET || 'fallback';

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (
      payload.type !== 'access' ||
      !payload.userId ||
      !payload.tenantId ||
      !payload.sid ||
      typeof payload.ver !== 'number'
    ) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Access token không hợp lệ.',
      );
    }

    await this.authService.validateSessionAndVersion(
      payload.userId,
      payload.sid,
      payload.ver,
    );

    return {
      userId: payload.userId,
      tenantId: payload.tenantId,
      employeeId: payload.employeeId ?? null,
      email: payload.email,
      authVersion: payload.ver,
      branchRoles: payload.branchRoles ?? [],
      sessionId: payload.sid,
    };
  }
}
