import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';

export const FACE_VECTOR_DIMENSIONS = 512;

export interface FaceMatchResult {
  matched: boolean;
  employeeId: string;
  fullName: string;
  employeeCode: string;
  score: number;
}

interface RawFaceMatchRow {
  employee_id: string;
  full_name: string;
  employee_code: string;
  score: number;
}

@Injectable()
export class VectorHelper {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Validates that the descriptor is a 512-dimensional finite float array
   * and converts it into a pgvector literal string such as "[0.1,-0.2,...]".
   */
  formatVectorLiteral(descriptor: readonly number[]): string {
    if (!Array.isArray(descriptor) || descriptor.length !== FACE_VECTOR_DIMENSIONS) {
      throw new BadRequestException(
        `Face descriptor must contain exactly ${FACE_VECTOR_DIMENSIONS} dimensions`,
      );
    }

    for (let i = 0; i < descriptor.length; i++) {
      const value = descriptor[i];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BadRequestException(
          `Face descriptor contains invalid number at index ${i}`,
        );
      }
    }

    return `[${descriptor.join(',')}]`;
  }

  /**
   * Stores a 512-dimension face embedding vector for an employee within a tenant.
   */
  async insertFaceEmbedding(params: {
    tenantId: string;
    employeeId: string;
    descriptor: readonly number[];
    angleLabel: string;
    modelVersion?: string;
  }): Promise<void> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);
    const modelVersion = params.modelVersion ?? 'mobilefacenet_v1';

    await this.prisma.$executeRaw`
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
   * Finds the closest active/probation employee in the same tenant using
   * pgvector cosine distance (<=>). Returns the top candidate and whether
   * its similarity score meets the configured threshold.
   */
  async findClosestEmployeeByFace(params: {
    tenantId: string;
    descriptor: readonly number[];
    threshold?: number;
  }): Promise<FaceMatchResult | null> {
    const vectorLiteral = this.formatVectorLiteral(params.descriptor);
    const threshold = params.threshold ?? 0.85;

    const rows = await this.prisma.$queryRaw<RawFaceMatchRow[]>`
      SELECT
        f.employee_id::text AS employee_id,
        e.full_name AS full_name,
        e.employee_code AS employee_code,
        (1 - (f.descriptor <=> ${vectorLiteral}::vector(512)))::float8 AS score
      FROM face_embedding_samples f
      INNER JOIN employees e ON e.id = f.employee_id
      WHERE f.tenant_id = ${params.tenantId}::uuid
        AND e.tenant_id = ${params.tenantId}::uuid
        AND e.deleted_at IS NULL
        AND e.status IN ('active', 'probation')
      ORDER BY f.descriptor <=> ${vectorLiteral}::vector(512) ASC
      LIMIT 1
    `;

    const closest = rows[0];
    if (!closest) {
      return null;
    }

    const score = Number(closest.score);
    return {
      matched: score >= threshold,
      employeeId: closest.employee_id,
      fullName: closest.full_name,
      employeeCode: closest.employee_code,
      score,
    };
  }
}
