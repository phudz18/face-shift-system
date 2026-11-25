import { ApiProperty } from '@nestjs/swagger';

export class PaginationMetaDto {
  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;

  @ApiProperty()
  hasNextPage!: boolean;

  static create(total: number, page: number, limit: number): PaginationMetaDto {
    const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
    return {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
    };
  }
}
