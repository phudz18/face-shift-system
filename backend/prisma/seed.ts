import { BranchRole, EmployeeStatus, PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const BCRYPT_SALT_ROUNDS = 10;

async function ensureUserBranchRole(params: {
  userId: string;
  branchId: string | null;
  role: BranchRole;
}): Promise<void> {
  const existing = await prisma.userBranchRole.findFirst({
    where: {
      userId: params.userId,
      branchId: params.branchId,
      role: params.role,
    },
    select: { id: true },
  });

  if (!existing) {
    await prisma.userBranchRole.create({
      data: {
        userId: params.userId,
        branchId: params.branchId,
        role: params.role,
      },
    });
  }
}

async function main(): Promise<void> {
  console.log('Starting database seed...');

  // 1. Tenant mặc định
  const tenant = await prisma.tenant.upsert({
    where: { code: 'DEMO_CORP' },
    update: {
      name: 'Face Shift Demo Corp',
      status: 'active',
    },
    create: {
      name: 'Face Shift Demo Corp',
      code: 'DEMO_CORP',
      status: 'active',
    },
  });

  // 2. Cấu hình mặc định cho Tenant (TenantSettings)
  await prisma.tenantSettings.upsert({
    where: { tenantId: tenant.id },
    update: {},
    create: {
      tenantId: tenant.id,
      faceMatchThreshold: 0.85,
      maxFaceRetries: 3,
      autoClockoutHours: 12,
    },
  });

  // 3. Chi nhánh mẫu (2 chi nhánh để test phân quyền đa chi nhánh)
  const hqBranch = await prisma.branch.upsert({
    where: {
      tenantId_code: {
        tenantId: tenant.id,
        code: 'HQ_HN',
      },
    },
    update: {
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      code: 'HQ_HN',
      name: 'Trụ sở chính Hà Nội',
      address: 'Tầng 5, Tòa nhà Tech, Cầu Giấy, Hà Nội',
      timezone: 'Asia/Ho_Chi_Minh',
      currency: 'VND',
      weeklyOffDays: [0, 6],
      coordinates: { latitude: 21.0285, longitude: 105.8542 },
      availabilityCutoffDay: 6,
      availabilityCutoffTime: '18:00',
    },
  });

  const hcmBranch = await prisma.branch.upsert({
    where: {
      tenantId_code: {
        tenantId: tenant.id,
        code: 'CN_HCM',
      },
    },
    update: {
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      code: 'CN_HCM',
      name: 'Chi nhánh Quận 1 TP.HCM',
      address: '123 Nguyễn Huệ, Quận 1, TP.HCM',
      timezone: 'Asia/Ho_Chi_Minh',
      currency: 'VND',
      weeklyOffDays: [0, 6],
      coordinates: { latitude: 10.7769, longitude: 106.7009 },
      availabilityCutoffDay: 6,
      availabilityCutoffTime: '18:00',
    },
  });

  // 4. Phòng ban mẫu
  const opsDept = await prisma.department.upsert({
    where: {
      branchId_code: {
        branchId: hqBranch.id,
        code: 'OPS',
      },
    },
    update: {},
    create: {
      tenantId: tenant.id,
      branchId: hqBranch.id,
      code: 'OPS',
      name: 'Vận hành & Quản trị',
    },
  });

  const salesDept = await prisma.department.upsert({
    where: {
      branchId_code: {
        branchId: hqBranch.id,
        code: 'SALES',
      },
    },
    update: {},
    create: {
      tenantId: tenant.id,
      branchId: hqBranch.id,
      code: 'SALES',
      name: 'Kinh doanh & Thu ngân',
    },
  });

  await prisma.department.upsert({
    where: {
      branchId_code: {
        branchId: hcmBranch.id,
        code: 'SERVICE',
      },
    },
    update: {},
    create: {
      tenantId: tenant.id,
      branchId: hcmBranch.id,
      code: 'SERVICE',
      name: 'Dịch vụ Khách hàng',
    },
  });

  // 5. Hồ sơ Nhân sự mẫu cho Manager và Staff
  const managerEmployee = await prisma.employee.upsert({
    where: {
      tenantId_employeeCode: {
        tenantId: tenant.id,
        employeeCode: 'NV001',
      },
    },
    update: {
      status: EmployeeStatus.active,
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      branchId: hqBranch.id,
      departmentId: opsDept.id,
      employeeCode: 'NV001',
      fullName: 'Trần Quản Lý',
      status: EmployeeStatus.active,
      phone: '0901000001',
      employmentStartDate: new Date('2026-01-01'),
    },
  });

  const staffEmployee = await prisma.employee.upsert({
    where: {
      tenantId_employeeCode: {
        tenantId: tenant.id,
        employeeCode: 'NV002',
      },
    },
    update: {
      status: EmployeeStatus.active,
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      branchId: hqBranch.id,
      departmentId: salesDept.id,
      employeeCode: 'NV002',
      fullName: 'Nguyễn Nhân Viên',
      status: EmployeeStatus.active,
      phone: '0901000002',
      employmentStartDate: new Date('2026-02-01'),
    },
  });

  // 6. Tài khoản đăng nhập mẫu (Owner / Manager / Staff)
  const [ownerPasswordHash, managerPasswordHash, staffPasswordHash] =
    await Promise.all([
      bcrypt.hash('Admin@123', BCRYPT_SALT_ROUNDS),
      bcrypt.hash('Manager@123', BCRYPT_SALT_ROUNDS),
      bcrypt.hash('Staff@123', BCRYPT_SALT_ROUNDS),
    ]);

  const ownerUser = await prisma.user.upsert({
    where: { email: 'owner@faceshift.vn' },
    update: {
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      employeeId: null,
      email: 'owner@faceshift.vn',
      phone: '0900000000',
      passwordHash: ownerPasswordHash,
      authVersion: 1,
    },
  });

  const managerUser = await prisma.user.upsert({
    where: { email: 'manager@faceshift.vn' },
    update: {
      employeeId: managerEmployee.id,
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      employeeId: managerEmployee.id,
      email: 'manager@faceshift.vn',
      phone: '0901000001',
      passwordHash: managerPasswordHash,
      authVersion: 1,
    },
  });

  const staffUser = await prisma.user.upsert({
    where: { email: 'staff@faceshift.vn' },
    update: {
      employeeId: staffEmployee.id,
      deletedAt: null,
    },
    create: {
      tenantId: tenant.id,
      employeeId: staffEmployee.id,
      email: 'staff@faceshift.vn',
      phone: '0901000002',
      passwordHash: staffPasswordHash,
      authVersion: 1,
    },
  });

  // 7. Gán quyền theo chi nhánh (Owner: branchId = null toàn công ty)
  await Promise.all([
    ensureUserBranchRole({
      userId: ownerUser.id,
      branchId: null,
      role: BranchRole.owner,
    }),
    ensureUserBranchRole({
      userId: managerUser.id,
      branchId: hqBranch.id,
      role: BranchRole.manager,
    }),
    ensureUserBranchRole({
      userId: staffUser.id,
      branchId: hqBranch.id,
      role: BranchRole.staff,
    }),
  ]);

  console.log('Seed completed successfully:');
  console.log(`- Tenant: ${tenant.name} (${tenant.code})`);
  console.log(`- Branches: ${hqBranch.code}, ${hcmBranch.code}`);
  console.log('- Accounts:');
  console.log('  * Owner   : owner@faceshift.vn / Admin@123');
  console.log('  * Manager : manager@faceshift.vn / Manager@123 (HQ_HN)');
  console.log('  * Staff   : staff@faceshift.vn / Staff@123 (HQ_HN)');
}

try {
  await main();
} catch (error) {
  console.error('Seed failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
