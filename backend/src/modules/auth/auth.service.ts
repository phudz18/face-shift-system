import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  AuditAction,
  BranchRole,
  EmployeeStatus,
  Prisma,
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
import type {
  AuthenticatedUser,
  BranchRoleAssignment,
} from '../../common/decorators/current-user.decorator.js';
import { nowUtc } from '../../common/utils/date-time.util.js';
import {
  comparePassword,
  hashPassword,
  sha256Hex,
} from '../../common/utils/hash.util.js';
import type { JwtConfig } from '../../config/jwt.config.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { RedisService } from '../../core/redis/redis.service.js';
import type { ChangePasswordDto } from './dto/change-password.dto.js';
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

export interface AuthMeProfile extends AuthUserProfile {
  phone: string | null;
  hasPassword: boolean;
  googleLinked: boolean;
  employee: {
    id: string;
    employeeCode: string;
    fullName: string;
    branchId: string;
    departmentId: string | null;
    status: EmployeeStatus;
  } | null;
}

export type AuthAuditHook = (params: {
  tenantId: string;
  actorId: string;
  action: AuditAction;
  targetTable: string;
  targetId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
}) => Promise<void>;

export interface AuditActorSummary {
  id: string;
  email: string;
  employeeId: string | null;
  employeeCode: string | null;
  fullName: string | null;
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
  private auditHook: AuthAuditHook | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly googleStrategy: GoogleStrategy,
  ) {}

  registerAuditHook(hook: AuthAuditHook): void {
    this.auditHook = hook;
  }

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
   * Luồng L9: Lấy thông tin hồ sơ tài khoản đang đăng nhập kèm thông tin nhân sự & quyền chi nhánh
   */
  async getMe(userId: string, tenantId: string): Promise<AuthMeProfile> {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
        tenantId,
        deletedAt: null,
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    if (!user) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Tài khoản không tồn tại hoặc đã bị vô hiệu hóa.',
      );
    }

    this.assertUserCanAuthenticate(user);

    const activeEmployee =
      user.employee && user.employee.deletedAt === null ? user.employee : null;

    return {
      id: user.id,
      email: user.email,
      phone: user.phone ?? activeEmployee?.phone ?? null,
      tenantId: user.tenantId,
      tenantName: user.tenant.name,
      employeeId: activeEmployee?.id ?? null,
      fullName: activeEmployee?.fullName ?? null,
      hasPassword: Boolean(user.passwordHash),
      googleLinked: Boolean(user.googleSubject),
      employee: activeEmployee
        ? {
            id: activeEmployee.id,
            employeeCode: activeEmployee.employeeCode,
            fullName: activeEmployee.fullName,
            branchId: activeEmployee.branchId,
            departmentId: activeEmployee.departmentId,
            status: activeEmployee.status,
          }
        : null,
      branchRoles: user.branchRoles.map((r) => ({
        branchId: r.branchId,
        role: r.role,
      })),
    };
  }

  /**
   * Luồng L10: Tự thay đổi mật khẩu tài khoản cá nhân (thu hồi các phiên khác & cấp cặp Token mới)
   */
  async changePassword(
    actor: AuthenticatedUser,
    dto: ChangePasswordDto,
    meta: AuthRequestMeta,
  ): Promise<AuthTokenResponse> {
    const user = await this.prisma.user.findFirst({
      where: {
        id: actor.userId,
        tenantId: actor.tenantId,
        deletedAt: null,
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    if (!user) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Tài khoản không tồn tại hoặc đã bị vô hiệu hóa.',
      );
    }

    this.assertUserCanAuthenticate(user);

    if (user.passwordHash) {
      if (!dto.currentPassword) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Vui lòng nhập mật khẩu hiện tại (currentPassword).',
        );
      }

      const isCurrentValid = await comparePassword(
        dto.currentPassword,
        user.passwordHash,
      );
      if (!isCurrentValid) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Mật khẩu hiện tại không chính xác.',
        );
      }

      if (dto.currentPassword === dto.newPassword) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Mật khẩu mới không được trùng với mật khẩu hiện tại.',
        );
      }
    }

    const newPasswordHash = await hashPassword(dto.newPassword);

    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: newPasswordHash,
        authVersion: { increment: 1 },
      },
      include: {
        tenant: true,
        employee: true,
        branchRoles: true,
      },
    });

    const userSessionsKey = this.getUserSessionsKey(user.id);
    const oldSessionIds =
      (await this.redisService.getJson<string[]>(userSessionsKey)) ?? [];
    const keysToDelete = [
      ...oldSessionIds.map((sid) => this.getSessionKey(sid)),
      userSessionsKey,
      this.getUserVersionKey(user.id),
    ];
    await this.redisService.del(...keysToDelete);

    const freshTokens = await this.issueTokenPair(updatedUser, meta);

    if (this.auditHook) {
      await this.auditHook({
        tenantId: updatedUser.tenantId,
        actorId: updatedUser.id,
        action: AuditAction.UPDATE,
        targetTable: 'users',
        targetId: updatedUser.id,
        newValues: {
          selfPasswordChanged: true,
          authVersion: updatedUser.authVersion,
        },
      });
    }

    return freshTokens;
  }

  // ───────────────────────── API Nội bộ Quản lý User & BranchRole cho EmployeeService ─────────────────────────

  async assertEmailAvailable(email: string): Promise<void> {
    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        'Địa chỉ email này đã được sử dụng cho một tài khoản khác.',
      );
    }
  }

  async createEmployeeUserInTx(
    tx: Prisma.TransactionClient,
    params: {
      tenantId: string;
      employeeId: string;
      email: string;
      phone?: string | null;
      passwordHash: string | null;
      roles: BranchRoleAssignment[];
    },
  ): Promise<string> {
    const user = await tx.user.create({
      data: {
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        email: params.email,
        phone: params.phone ?? null,
        passwordHash: params.passwordHash,
        authVersion: 1,
      },
    });

    if (params.roles.length > 0) {
      await tx.userBranchRole.createMany({
        data: params.roles.map((r) => ({
          userId: user.id,
          branchId: r.branchId,
          role: r.role,
        })),
      });
    }

    return user.id;
  }

  async updateEmployeeUserInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      passwordHash?: string;
      roles?: BranchRoleAssignment[];
    },
  ): Promise<void> {
    if (params.passwordHash !== undefined) {
      await tx.user.update({
        where: { id: params.userId },
        data: { passwordHash: params.passwordHash },
      });
    }

    if (params.roles !== undefined) {
      await tx.userBranchRole.deleteMany({
        where: { userId: params.userId },
      });
      if (params.roles.length > 0) {
        await tx.userBranchRole.createMany({
          data: params.roles.map((r) => ({
            userId: params.userId,
            branchId: r.branchId,
            role: r.role,
          })),
        });
      }
    }
  }

  async rebindStaffRoleOnBranchTransferInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      existingRoles: BranchRoleAssignment[];
      fromBranchId: string;
      toBranchId: string;
    },
  ): Promise<void> {
    const alreadyHasStaffInNewBranch = params.existingRoles.some(
      (r) => r.role === BranchRole.staff && r.branchId === params.toBranchId,
    );

    await tx.userBranchRole.deleteMany({
      where: {
        userId: params.userId,
        branchId: params.fromBranchId,
        role: BranchRole.staff,
      },
    });

    const hadStaffInOldBranch = params.existingRoles.some(
      (r) => r.role === BranchRole.staff && r.branchId === params.fromBranchId,
    );

    if (hadStaffInOldBranch && !alreadyHasStaffInNewBranch) {
      await tx.userBranchRole.create({
        data: {
          userId: params.userId,
          branchId: params.toBranchId,
          role: BranchRole.staff,
        },
      });
    }
  }

  async softDeleteUserInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    deletedAt: Date,
  ): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { deletedAt },
    });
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
   * API nội bộ cho NotificationGateway: Giải mã Access Token và kiểm tra phiên sống trên Redis
   */
  async verifyAccessTokenForSocket(
    rawToken: string,
  ): Promise<AuthenticatedUser> {
    const cleanToken = rawToken.replace(/^Bearer\s+/i, '').trim();
    if (!cleanToken) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Thiếu Access Token kết nối WebSocket.',
      );
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(
        cleanToken,
        {
          secret: this.getJwtConfig().accessSecret,
        },
      );
    } catch {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Access Token WebSocket không hợp lệ hoặc đã hết hạn.',
      );
    }

    if (
      payload.type !== 'access' ||
      !payload.userId ||
      !payload.tenantId ||
      !payload.sid ||
      typeof payload.ver !== 'number'
    ) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Định dạng Access Token WebSocket không hợp lệ.',
      );
    }

    await this.validateSessionAndVersion(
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

  /**
   * API nội bộ cho NotificationService: Ánh xạ employeeId -> userId đang hoạt động trong Tenant
   */
  async resolveActiveUserMapByEmployeeIds(
    tenantId: string,
    employeeIds: string[],
  ): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(employeeIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const users = await this.prisma.user.findMany({
      where: {
        tenantId,
        deletedAt: null,
        employeeId: { in: uniqueIds },
      },
      select: {
        id: true,
        employeeId: true,
      },
    });

    const map = new Map<string, string>();
    for (const u of users) {
      if (u.employeeId) {
        map.set(u.employeeId, u.id);
      }
    }
    return map;
  }

  /**
   * API nội bộ cho NotificationService: Lấy danh sách userId đang hoạt động theo vai trò tại Chi nhánh (hoặc toàn công ty)
   */
  async resolveActiveUserIdsByBranchRoles(params: {
    tenantId: string;
    branchId?: string | null;
    roles: BranchRole[];
  }): Promise<string[]> {
    if (params.roles.length === 0) {
      return [];
    }

    const users = await this.prisma.user.findMany({
      where: {
        tenantId: params.tenantId,
        deletedAt: null,
        branchRoles: {
          some: {
            role: { in: params.roles },
            ...(params.branchId
              ? {
                  OR: [{ branchId: params.branchId }, { branchId: null }],
                }
              : {}),
          },
        },
      },
      select: { id: true },
    });

    return users.map((u) => u.id);
  }

  /**
   * API nội bộ cho AuditService: Tra cứu thông tin hiển thị an toàn của các tài khoản thực hiện hành động
   */
  async resolveActorSummariesByIds(
    tenantId: string,
    userIds: string[],
  ): Promise<Map<string, AuditActorSummary>> {
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const users = await this.prisma.user.findMany({
      where: {
        tenantId,
        id: { in: uniqueIds },
      },
      select: {
        id: true,
        email: true,
        employeeId: true,
        employee: {
          select: {
            employeeCode: true,
            fullName: true,
          },
        },
      },
    });

    const map = new Map<string, AuditActorSummary>();
    for (const u of users) {
      map.set(u.id, {
        id: u.id,
        email: u.email,
        employeeId: u.employeeId,
        employeeCode: u.employee?.employeeCode ?? null,
        fullName: u.employee?.fullName ?? null,
      });
    }
    return map;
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
