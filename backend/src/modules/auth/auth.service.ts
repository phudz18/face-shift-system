import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  EmployeeStatus,
  type Employee,
  type Tenant,
  type User,
  type UserBranchRole,
} from '@prisma/client';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import {
  LOGIN_LOCK_SECONDS,
  LOGIN_MAX_ATTEMPTS,
} from '../../common/constants/system.constant.js';
import type { BranchRoleAssignment } from '../../common/decorators/current-user.decorator.js';
import { nowUtc } from '../../common/utils/date-time.util.js';
import { comparePassword, sha256Hex } from '../../common/utils/hash.util.js';
import type { JwtConfig } from '../../config/jwt.config.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { RedisService } from '../../core/redis/redis.service.js';
import type { GoogleLoginDto } from './dto/google-login.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { GoogleStrategy } from './strategies/google.strategy.js';

export interface AccessTokenPayload {
  userId: string;
  tenantId: string;
  employeeId: string | null;
  email: string;
  branchRoles: BranchRoleAssignment[];
  sid: string;
  ver: number;
  type: 'access';
  iat?: number;
  exp?: number;
}

export interface RefreshTokenPayload {
  userId: string;
  sid: string;
  jti: string;
  ver: number;
  type: 'refresh';
  iat?: number;
  exp?: number;
}

export interface RedisSessionData {
  userId: string;
  tenantId: string;
  refreshTokenHash: string;
  authVersion: number;
  userAgent: string;
  ipAddress: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface AuthRequestMeta {
  ipAddress?: string;
  userAgent?: string;
}

export interface AuthUserProfile {
  id: string;
  email: string;
  tenantId: string;
  tenantName: string;
  employeeId: string | null;
  fullName: string | null;
  branchRoles: BranchRoleAssignment[];
}

export interface AuthTokenResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: AuthUserProfile;
}

type UserWithRelations = User & {
  tenant: Tenant;
  employee: Employee | null;
  branchRoles: UserBranchRole[];
};

const DEFAULT_ACCESS_TTL_SECONDS = 900; // 15m
const DEFAULT_REFRESH_TTL_SECONDS = 604800; // 7d

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly googleStrategy: GoogleStrategy,
  ) {}

  /**
   * Luồng L1: Đăng nhập bằng Email + Mật khẩu
   */
  async login(
    dto: LoginDto,
    meta: AuthRequestMeta = {},
  ): Promise<AuthTokenResponse> {
    const email = dto.email.trim().toLowerCase();
    await this.assertNotLockedOut(email);

    const user = await this.prisma.user.findFirst({
      where: {
        email,
        deletedAt: null,
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    const isPasswordValid =
      user !== null &&
      user.passwordHash !== null &&
      (await comparePassword(dto.password, user.passwordHash));

    if (!user || !isPasswordValid) {
      await this.recordFailedLoginAttempt(email, meta.ipAddress);
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Email hoặc mật khẩu không chính xác.',
      );
    }

    this.assertUserCanAuthenticate(user);
    await this.clearFailedLoginAttempts(email);

    return this.issueTokenPair(user, meta);
  }

  /**
   * Luồng L2: Đăng nhập bằng Google ID Token (chỉ cho tài khoản đã được tạo sẵn)
   */
  async googleLogin(
    dto: GoogleLoginDto,
    meta: AuthRequestMeta = {},
  ): Promise<AuthTokenResponse> {
    const profile = await this.googleStrategy.verifyIdToken(dto.idToken);

    let user = await this.prisma.user.findFirst({
      where: {
        googleSubject: profile.sub,
        deletedAt: null,
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    if (!user) {
      const userByEmail = await this.prisma.user.findFirst({
        where: {
          email: profile.email,
          deletedAt: null,
        },
        include: {
          tenant: true,
          employee: true,
          branchRoles: true,
        },
      });

      if (!userByEmail) {
        throw new BusinessException(
          ErrorCode.ERR_UNAUTHORIZED,
          'Tài khoản chưa được cấp quyền truy cập hệ thống.',
        );
      }

      if (
        userByEmail.googleSubject &&
        userByEmail.googleSubject !== profile.sub
      ) {
        throw new BusinessException(
          ErrorCode.ERR_UNAUTHORIZED,
          'Tài khoản đã được liên kết với một Google ID khác.',
        );
      }

      user = await this.prisma.user.update({
        where: { id: userByEmail.id },
        data: { googleSubject: profile.sub },
        include: {
          tenant: true,
          employee: true,
          branchRoles: true,
        },
      });
    }

    this.assertUserCanAuthenticate(user);

    return this.issueTokenPair(user, meta);
  }

  /**
   * Luồng L3: Kiểm tra phiên sid và authVersion trên mỗi Private Request
   */
  async validateSessionAndVersion(
    userId: string,
    sessionId: string,
    tokenVersion: number,
  ): Promise<void> {
    try {
      const session = await this.redisService.getJson<RedisSessionData>(
        this.getSessionKey(sessionId),
      );
      if (!session || session.userId !== userId) {
        throw new BusinessException(
          ErrorCode.ERR_UNAUTHORIZED,
          'Phiên đăng nhập không tồn tại hoặc đã đăng xuất.',
        );
      }

      const currentVersion = await this.getCurrentAuthVersion(userId);
      if (currentVersion === null || currentVersion !== tokenVersion) {
        throw new BusinessException(
          ErrorCode.ERR_UNAUTHORIZED,
          'Phiên đăng nhập đã bị thu hồi, vui lòng đăng nhập lại.',
        );
      }
    } catch (error) {
      if (error instanceof BusinessException) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Fail-closed session check error for user ${userId}: ${msg}`,
      );
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Không thể xác thực phiên làm việc hiện tại.',
      );
    }
  }

  /**
   * Luồng L4 & L5: Làm mới cặp Token & Phát hiện Token Reuse Attack
   */
  async refreshToken(
    dto: RefreshTokenDto,
    meta: AuthRequestMeta = {},
  ): Promise<AuthTokenResponse> {
    const jwtConfig = this.getJwtConfig();

    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        dto.refreshToken,
        {
          secret: jwtConfig.refreshSecret,
        },
      );
    } catch {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Refresh token không hợp lệ hoặc đã hết hạn.',
      );
    }

    if (
      payload.type !== 'refresh' ||
      !payload.userId ||
      !payload.sid ||
      typeof payload.ver !== 'number'
    ) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Cấu trúc Refresh token không hợp lệ.',
      );
    }

    const sessionKey = this.getSessionKey(payload.sid);
    const session =
      await this.redisService.getJson<RedisSessionData>(sessionKey);

    if (!session || session.userId !== payload.userId) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Phiên đăng nhập không tồn tại hoặc đã hết hạn.',
      );
    }

    const incomingHash = sha256Hex(dto.refreshToken);
    if (incomingHash !== session.refreshTokenHash) {
      // Luồng L5: Token Reuse Attack -> thu hồi toàn bộ phiên của User
      this.logger.warn(
        `Token reuse detected for userId=${payload.userId} tenantId=${session.tenantId} sid=${payload.sid} ip=${meta.ipAddress ?? '-'}`,
      );
      await this.revokeAllSessions(payload.userId, session.tenantId);
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Phiên đăng nhập không còn hợp lệ, vui lòng đăng nhập lại.',
      );
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: payload.userId,
        deletedAt: null,
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    if (!user || user.authVersion !== payload.ver) {
      await this.removeSingleSession(payload.userId, payload.sid);
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Phiên đăng nhập đã bị thu hồi, vui lòng đăng nhập lại.',
      );
    }

    try {
      this.assertUserCanAuthenticate(user);
    } catch (error) {
      await this.removeSingleSession(user.id, payload.sid);
      throw error;
    }

    return this.rotateSessionTokenPair(user, session, payload.sid, meta);
  }

  /**
   * Luồng L6: Đăng xuất phiên hiện tại
   */
  async logout(userId: string, sessionId?: string): Promise<null> {
    if (sessionId) {
      await this.removeSingleSession(userId, sessionId);
      this.logger.log(`User ${userId} logged out session ${sessionId}`);
    }
    return null;
  }

  /**
   * Luồng L7: Thu hồi toàn bộ phiên đăng nhập của User tức thì (Force Revoke)
   */
  async revokeAllSessions(userId: string, tenantId?: string): Promise<void> {
    // Bước 1: Tăng authVersion trong Database trước để chặn mọi Token cũ ngay cả khi Redis gặp sự cố
    await this.prisma.user.updateMany({
      where: {
        id: userId,
        ...(tenantId ? { tenantId } : {}),
      },
      data: {
        authVersion: {
          increment: 1,
        },
      },
    });

    // Bước 2: Xóa toàn bộ phiên và bộ đệm authVersion trên Redis
    const userSessionsKey = this.getUserSessionsKey(userId);
    const sessionIds =
      (await this.redisService.getJson<string[]>(userSessionsKey)) ?? [];

    const keysToDelete = [
      ...sessionIds.map((sid) => this.getSessionKey(sid)),
      userSessionsKey,
      this.getUserVersionKey(userId),
    ];

    await this.redisService.del(...keysToDelete);
    this.logger.log(
      `Revoked all sessions (${sessionIds.length}) for userId=${userId}`,
    );
  }

  /**
   * Kiểm tra điều kiện tài khoản đủ tư cách đăng nhập (Tenant active, Employee hợp lệ, có BranchRole)
   */
  private assertUserCanAuthenticate(user: UserWithRelations): void {
    if (user.tenant.status !== 'active') {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Tổ chức của bạn đang tạm ngưng hoạt động.',
      );
    }

    if (user.employee) {
      const isEmployeeValid =
        user.employee.deletedAt === null &&
        (user.employee.status === EmployeeStatus.active ||
          user.employee.status === EmployeeStatus.probation);

      if (!isEmployeeValid) {
        throw new BusinessException(
          ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE,
          'Nhân viên đang bị đình chỉ hoặc đã nghỉ việc.',
        );
      }
    }

    if (user.branchRoles.length === 0) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Tài khoản chưa được phân quyền chi nhánh trên hệ thống.',
      );
    }
  }

  /**
   * Thủ tục 4.1: Cấp cặp Token mới và khởi tạo phiên đăng nhập trong Redis
   */
  private async issueTokenPair(
    user: UserWithRelations,
    meta: AuthRequestMeta,
  ): Promise<AuthTokenResponse> {
    const sid = randomUUID();
    const nowIso = nowUtc().toISOString();

    const session: RedisSessionData = {
      userId: user.id,
      tenantId: user.tenantId,
      refreshTokenHash: '',
      authVersion: user.authVersion,
      userAgent: meta.userAgent ?? 'unknown',
      ipAddress: meta.ipAddress ?? 'unknown',
      createdAt: nowIso,
      lastUsedAt: nowIso,
    };

    const response = await this.rotateSessionTokenPair(
      user,
      session,
      sid,
      meta,
    );

    const userSessionsKey = this.getUserSessionsKey(user.id);
    const existingSessions =
      (await this.redisService.getJson<string[]>(userSessionsKey)) ?? [];
    if (!existingSessions.includes(sid)) {
      const refreshTtlSeconds = this.getRefreshTtlSeconds();
      await this.redisService.setJson(
        userSessionsKey,
        [...existingSessions, sid],
        refreshTtlSeconds,
      );
    }

    this.logger.log(
      `Issued new session sid=${sid} for userId=${user.id} tenantId=${user.tenantId}`,
    );

    return response;
  }

  /**
   * Xoay vòng cặp Access Token + Refresh Token cho phiên sid hiện có
   */
  private async rotateSessionTokenPair(
    user: UserWithRelations,
    session: RedisSessionData,
    sid: string,
    meta: AuthRequestMeta,
  ): Promise<AuthTokenResponse> {
    const jwtConfig = this.getJwtConfig();
    const accessTtlSeconds = this.getAccessTtlSeconds();
    const refreshTtlSeconds = this.getRefreshTtlSeconds();

    const branchRoles: BranchRoleAssignment[] = user.branchRoles.map((r) => ({
      branchId: r.branchId,
      role: r.role,
    }));

    const accessPayload: AccessTokenPayload = {
      userId: user.id,
      tenantId: user.tenantId,
      employeeId: user.employeeId,
      email: user.email,
      branchRoles,
      sid,
      ver: user.authVersion,
      type: 'access',
    };

    const refreshPayload: RefreshTokenPayload = {
      userId: user.id,
      sid,
      jti: randomUUID(),
      ver: user.authVersion,
      type: 'refresh',
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: jwtConfig.accessSecret,
        expiresIn: accessTtlSeconds,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: jwtConfig.refreshSecret,
        expiresIn: refreshTtlSeconds,
      }),
    ]);

    const updatedSession: RedisSessionData = {
      ...session,
      refreshTokenHash: sha256Hex(refreshToken),
      authVersion: user.authVersion,
      userAgent: meta.userAgent ?? session.userAgent,
      ipAddress: meta.ipAddress ?? session.ipAddress,
      lastUsedAt: nowUtc().toISOString(),
    };

    await Promise.all([
      this.redisService.setJson(
        this.getSessionKey(sid),
        updatedSession,
        refreshTtlSeconds,
      ),
      this.redisService.set(
        this.getUserVersionKey(user.id),
        String(user.authVersion),
        accessTtlSeconds,
      ),
    ]);

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: accessTtlSeconds,
      user: {
        id: user.id,
        email: user.email,
        tenantId: user.tenantId,
        tenantName: user.tenant.name,
        employeeId: user.employeeId,
        fullName: user.employee?.fullName ?? null,
        branchRoles,
      },
    };
  }

  private async removeSingleSession(
    userId: string,
    sessionId: string,
  ): Promise<void> {
    await this.redisService.del(this.getSessionKey(sessionId));

    const userSessionsKey = this.getUserSessionsKey(userId);
    const sessions = await this.redisService.getJson<string[]>(userSessionsKey);
    if (sessions && sessions.length > 0) {
      const remaining = sessions.filter((sid) => sid !== sessionId);
      if (remaining.length === 0) {
        await this.redisService.del(userSessionsKey);
      } else {
        await this.redisService.setJson(
          userSessionsKey,
          remaining,
          this.getRefreshTtlSeconds(),
        );
      }
    }
  }

  private async getCurrentAuthVersion(userId: string): Promise<number | null> {
    const versionKey = this.getUserVersionKey(userId);
    const cached = await this.redisService.get(versionKey);
    if (cached !== null) {
      const parsed = Number.parseInt(cached, 10);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
        deletedAt: null,
      },
      select: {
        authVersion: true,
      },
    });

    if (!user) {
      return null;
    }

    await this.redisService.set(
      versionKey,
      String(user.authVersion),
      this.getAccessTtlSeconds(),
    );

    return user.authVersion;
  }

  /**
   * Luồng L8: Chống dò mật khẩu (Brute-force protection)
   */
  private async assertNotLockedOut(email: string): Promise<void> {
    const rawAttempts = await this.redisService.get(
      this.getLoginFailKey(email),
    );
    const attempts = rawAttempts ? Number.parseInt(rawAttempts, 10) : 0;

    if (attempts >= LOGIN_MAX_ATTEMPTS) {
      throw new BusinessException(
        ErrorCode.ERR_TOO_MANY_REQUESTS,
        'Tài khoản tạm thời bị khóa do đăng nhập sai quá 5 lần. Vui lòng thử lại sau 15 phút.',
      );
    }
  }

  private async recordFailedLoginAttempt(
    email: string,
    ipAddress?: string,
  ): Promise<void> {
    const count = await this.redisService.incrementWithWindow(
      this.getLoginFailKey(email),
      LOGIN_LOCK_SECONDS,
    );
    const maskedEmail = email.replace(/^(..).*(@.*)$/, '$1***$2');
    this.logger.warn(
      `Failed login attempt (${count}/${LOGIN_MAX_ATTEMPTS}) for ${maskedEmail} from ip=${ipAddress ?? '-'}`,
    );
  }

  private async clearFailedLoginAttempts(email: string): Promise<void> {
    await this.redisService.del(this.getLoginFailKey(email));
  }

  private getJwtConfig(): JwtConfig {
    return (
      this.configService.get<JwtConfig>('jwt') ?? {
        accessSecret: process.env.JWT_ACCESS_SECRET ?? '',
        accessExpiration: '15m',
        refreshSecret: process.env.JWT_REFRESH_SECRET ?? '',
        refreshExpiration: '7d',
      }
    );
  }

  private getAccessTtlSeconds(): number {
    return this.parseDurationToSeconds(
      this.getJwtConfig().accessExpiration,
      DEFAULT_ACCESS_TTL_SECONDS,
    );
  }

  private getRefreshTtlSeconds(): number {
    return this.parseDurationToSeconds(
      this.getJwtConfig().refreshExpiration,
      DEFAULT_REFRESH_TTL_SECONDS,
    );
  }

  private parseDurationToSeconds(
    rawDuration: string,
    fallbackSeconds: number,
  ): number {
    const match = /^(\d+)\s*([smhd])?$/i.exec(rawDuration.trim());
    if (!match) {
      return fallbackSeconds;
    }

    const amount = Number.parseInt(match[1]!, 10);
    const unit = (match[2] ?? 's').toLowerCase();

    switch (unit) {
      case 's':
        return amount;
      case 'm':
        return amount * 60;
      case 'h':
        return amount * 3600;
      case 'd':
        return amount * 86400;
      default:
        return fallbackSeconds;
    }
  }

  private getSessionKey(sid: string): string {
    return `auth:session:${sid}`;
  }

  private getUserSessionsKey(userId: string): string {
    return `auth:user-sessions:${userId}`;
  }

  private getUserVersionKey(userId: string): string {
    return `auth:user-ver:${userId}`;
  }

  private getLoginFailKey(email: string): string {
    return `auth:login-fail:${email}`;
  }
}
