import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export const SYNC_SOURCE_TYPES = ['LDAP', 'ODATA'] as const;

export class CreateSyncSourceDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ enum: SYNC_SOURCE_TYPES })
  @IsIn(SYNC_SOURCE_TYPES)
  type!: (typeof SYNC_SOURCE_TYPES)[number];

  @ApiProperty({
    description: 'Параметры подключения и маппинга полей',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  config!: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Пароль/токен; хранится в зашифрованном виде',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  secret?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateSyncSourceDto extends PartialType(CreateSyncSourceDto) {}
