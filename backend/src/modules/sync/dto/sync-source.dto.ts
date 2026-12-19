import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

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

export class SyncTreeUserDto {
  @ApiProperty()
  @IsString()
  @MaxLength(320)
  email!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  department?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  position?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  groupKeys?: string[];
}

export class SyncTreeGroupDto {
  @ApiPropertyOptional({
    description: 'Ключ группы во внешней системе (по умолчанию = name)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  key?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ description: 'Ключ родительской группы (иерархия)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  parentKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  parentName?: string;
}

export class SyncTreeRelationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(320)
  userEmail?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(320)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  groupKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  groupName?: string;
}

export class SyncTreeDto {
  @ApiProperty({ type: [SyncTreeUserDto] })
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => SyncTreeUserDto)
  users!: SyncTreeUserDto[];

  @ApiPropertyOptional({ type: [SyncTreeGroupDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => SyncTreeGroupDto)
  groups?: SyncTreeGroupDto[];

  @ApiPropertyOptional({ type: [SyncTreeRelationDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50000)
  @ValidateNested({ each: true })
  @Type(() => SyncTreeRelationDto)
  relations?: SyncTreeRelationDto[];

  @ApiPropertyOptional({ enum: ['add', 'replace'], default: 'add' })
  @IsOptional()
  @IsIn(['add', 'replace'])
  strategy?: 'add' | 'replace';

  @ApiPropertyOptional({
    description: 'Логический идентификатор источника (разделяет наборы данных)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sourceId?: string;
}
