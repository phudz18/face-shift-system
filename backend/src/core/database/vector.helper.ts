import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MIN_FACE_TOP2_MARGIN } from '../../common/constants/system.constant.js';
import { PrismaService } from './prisma.service.js';

export const FACE_VECTOR_DIMENSIONS = 512;

export interface FaceMatchResult {
  matched: boolean;
  ambiguous: boolean;
  employeeId: string;
  branchId: string;
  fullName: string;
  employeeCode: string;
  score: number;
  secondBestScore: number | null;
}

export interface DuplicateFaceCheckResult {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  score: number;
}

interface RawFaceMatchRow {
  employee_id: string;
  branch_id: string;
  full_name: string;
  employee_code: string;
  score: number;
}

interface RawConsistencyRow {
  max_score: number | null;
}

@Injectable()
export class VectorHelper {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Validates that the descriptor is a non-zero 512-dimensional finite float array
   * and converts it into a pgvector literal string such as "[0.1,-0.2,...]".
   */
  formatVectorLiteral(descriptor: readonly number[]): string {
    if (
      !Array.isArray(descriptor) ||
      descriptor.length !== FACE_VECTOR_DIMENSIONS
    ) {
      throw new BadRequestException(
        `Face descriptor must contain exactly ${FACE_VECTOR_DIMENSIONS} dimensions`,
      );
    }

    let sumSquares = 0;
    for (let i = 0; i < descriptor.length; i++) {
      const value = descriptor[i];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BadRequestException(
          `Face descriptor contains invalid number at index ${i}`,
        );
      }
      sumSquares += value * value;
    }

    if (sumSquares <= 0) {
      throw new BadRequestException(
        'Face descriptor cannot be a zero-magnitude vector',
      );
    }

    return `[${descriptor.join(',')}]`;
  }

  /**
   * Stores a 512-dimension face embedding vector for an employee within a tenant.
   */
  async insertFaceEmbedding(
    params: {
      tenantId: string;
      employeeId: string;
      descriptor: readonly number[];
      angleLabel: string;
      modelVersion?: string;
    },
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);
    const modelVersion = params.modelVersion ?? 'mobilefacenet_v1';

    await tx.$executeRaw`
      INSERT INTO face_embedding_samples (
        tenant_id,
        employee_id,
        descriptor,
        model_version,
        angle_label
      )
      VALUES (
        ${params.tenantId}::uuid,
        ${params.employeeId}::uuid,
        ${vectorLiteral}::vector(512),
        ${modelVersion},
        ${params.angleLabel}
      )
    `;
  }

  /**
   * Checks whether this face descriptor already belongs to ANOTHER employee
   * in the same tenant (Anti-Buddy-Punching / Face Deduplication).
   */
  async findDuplicateFaceOnOtherEmployee(params: {
    tenantId: string;
    excludeEmployeeId: string;
    descriptor: readonly number[];
    modelVersion: string;
    threshold: number;
  }): Promise<DuplicateFaceCheckResult | null> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);

    const rows = await this.prisma.$queryRaw<RawFaceMatchRow[]>`
      SELECT
        f.employee_id::text AS employee_id,
        e.branch_id::text AS branch_id,
        e.full_name AS full_name,
        e.employee_code AS employee_code,
        (1 - (f.descriptor <=> ${vectorLiteral}::vector(512)))::float8 AS score
      FROM face_embedding_samples f
      INNER JOIN employees e ON e.id = f.employee_id
      WHERE f.tenant_id = ${params.tenantId}::uuid
        AND e.tenant_id = ${params.tenantId}::uuid
        AND f.employee_id <> ${params.excludeEmployeeId}::uuid
        AND f.model_version = ${params.modelVersion}
        AND e.deleted_at IS NULL
      ORDER BY f.descriptor <=> ${vectorLiteral}::vector(512) ASC
      LIMIT 1
    `;

    const top = rows[0];
    if (!top) {
      return null;
    }

    const score = Number.isFinite(Number(top.score)) ? Number(top.score) : 0;
    if (score < params.threshold) {
      return null;
    }

    return {
      employeeId: top.employee_id,
      employeeCode: top.employee_code,
      fullName: top.full_name,
      score,
    };
  }

  /**
   * Computes the maximum similarity between a new angle sample and the SAME
   * employee's existing samples on other angles (prevents Split-Angle Fraud).
   * Returns null if the employee has no other samples of that modelVersion yet.
   */
  async getMaxSelfConsistencyScore(params: {
    tenantId: string;
    employeeId: string;
    excludeAngleLabel: string;
    modelVersion: string;
    descriptor: readonly number[];
  }): Promise<number | null> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);

    const rows = await this.prisma.$queryRaw<RawConsistencyRow[]>`
      SELECT
        MAX((1 - (f.descriptor <=> ${vectorLiteral}::vector(512)))::float8) AS max_score
      FROM face_embedding_samples f
      WHERE f.tenant_id = ${params.tenantId}::uuid
        AND f.employee_id = ${params.employeeId}::uuid
        AND f.model_version = ${params.modelVersion}
        AND f.angle_label <> ${params.excludeAngleLabel}
    `;

    const rawMax = rows[0]?.max_score;
    if (rawMax === null || rawMax === undefined) {
      return null;
    }

    const parsed = Number(rawMax);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /**
   * Finds the closest active/probation employee in the same tenant using
   * pgvector cosine distance (<=>) with HNSW index scan (LIMIT 10) and
   * enforces Top-2 margin safety against twins/lookalikes.
   */
  async findClosestEmployeeByFace(params: {
    tenantId: string;
    descriptor: readonly number[];
    threshold?: number;
    modelVersion?: string;
    minTop2Margin?: number;
  }): Promise<FaceMatchResult | null> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);
    const threshold = params.threshold ?? 0.85;
    const minTop2Margin = params.minTop2Margin ?? MIN_FACE_TOP2_MARGIN;
    const modelFilter = params.modelVersion
      ? Prisma.sql`AND f.model_version = ${params.modelVersion}`
      : Prisma.empty;

    // Pure ORDER BY <=> LIMIT 10 uses HNSW index directly; since each employee
    // has <= 5 angle samples, top 10 rows always include Top 2 distinct employees.
    const rows = await this.prisma.$queryRaw<RawFaceMatchRow[]>`
      SELECT
        f.employee_id::text AS employee_id,
        e.branch_id::text AS branch_id,
        e.full_name AS full_name,
        e.employee_code AS employee_code,
        (1 - (f.descriptor <=> ${vectorLiteral}::vector(512)))::float8 AS score
      FROM face_embedding_samples f
      INNER JOIN employees e ON e.id = f.employee_id
      WHERE f.tenant_id = ${params.tenantId}::uuid
        AND e.tenant_id = ${params.tenantId}::uuid
        AND e.deleted_at IS NULL
        AND e.status IN ('active', 'probation')
        ${modelFilter}
      ORDER BY f.descriptor <=> ${vectorLiteral}::vector(512) ASC
      LIMIT 10
    `;

    const bestRow = rows[0];
    if (!bestRow) {
      return null;
    }

    const bestScore = Number.isFinite(Number(bestRow.score))
      ? Number(bestRow.score)
      : 0;

    const secondEmployeeRow = rows.find(
      (r) => r.employee_id !== bestRow.employee_id,
    );
    const secondScore =
      secondEmployeeRow && Number.isFinite(Number(secondEmployeeRow.score))
        ? Number(secondEmployeeRow.score)
        : null;

    const isAmbiguous =
      bestScore >= threshold &&
      secondScore !== null &&
      secondScore >= threshold &&
      bestScore - secondScore < minTop2Margin;

    return {
      matched: bestScore >= threshold && !isAmbiguous,
      ambiguous: isAmbiguous,
      employeeId: bestRow.employee_id,
      branchId: bestRow.branch_id,
      fullName: bestRow.full_name,
      employeeCode: bestRow.employee_code,
      score: bestScore,
      secondBestScore: secondScore,
    };
  }
}
