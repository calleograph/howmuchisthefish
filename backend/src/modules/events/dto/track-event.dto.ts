import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * DTO события трекинга: только подписанный токен + тип + одноразовый nonce.
 * Полей содержимого формы здесь нет — ValidationPipe с forbidNonWhitelisted
 * отклонит лишние поля (второй уровень защиты поверх safe-скрипта).
 */
export class TrackEventDto {
  @ApiProperty({ description: 'Подписанный трекинг-токен вида t1.<raw>.<sig>' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  token!: string;

  @ApiProperty({ description: 'Одноразовый nonce, встроенный в страницу' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  nonce!: string;

  @ApiProperty({
    enum: ['link_clicked', 'form_submitted', 'reported_phishing'],
  })
  @IsIn(['link_clicked', 'form_submitted', 'reported_phishing'])
  type!: 'link_clicked' | 'form_submitted' | 'reported_phishing';
}

export class CredentialFieldDto {
  @ApiProperty()
  @IsString()
  @MaxLength(200)
  name!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(2000)
  value!: string;
}

/**
 * Используется ТОЛЬКО эндпоинтом /t/credential (buildCapturingFormScript) —
 * страница с явно включённым capturesCredentials. Значения шифруются
 * немедленно при приёме отдельным от APP_MASTER_KEY ключом.
 */
export class CredentialSubmitDto {
  @ApiProperty({ description: 'Подписанный трекинг-токен вида t1.<raw>.<sig>' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  token!: string;

  @ApiProperty({ description: 'Одноразовый nonce, встроенный в страницу' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  nonce!: string;

  @ApiProperty({ type: [CredentialFieldDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CredentialFieldDto)
  fields!: CredentialFieldDto[];
}

export class CredentialSubmitOptionalFieldsDto {
  @ApiProperty({ required: false, type: [CredentialFieldDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CredentialFieldDto)
  fields?: CredentialFieldDto[];
}
