import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from './pagination-meta.dto.js';

export interface PaginatedResult<T> {
  items: T[];
  meta: PaginationMetaDto;
  message?: string;
}

export class ApiResponseDto<T> {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 200 })
  statusCode!: number;

  @ApiProperty({ example: 'Thao tác thành công' })
  message!: string;

  @ApiPropertyOptional()
  data?: T;

  @ApiPropertyOptional({ type: () => PaginationMetaDto })
  meta?: PaginationMetaDto;
}

export class ApiErrorResponseDto {
  @ApiProperty({ example: false })
  success!: false;

  @ApiProperty({ example: 400 })
  statusCode!: number;

  @ApiProperty({ example: 'ERR_SHIFT_OVERLAP' })
  errorCode!: string;

  @ApiProperty({ example: 'Yêu cầu không hợp lệ.' })
  message!: string;

  @ApiProperty({ type: [String], example: [] })
  errors!: string[];

  @ApiProperty({ example: '2026-11-16T08:00:00.000Z' })
  timestamp!: string;
}
