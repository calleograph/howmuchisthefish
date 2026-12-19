import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  Max,
} from 'class-validator';

export class CreateApiTokenDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({
    type: [String],
    description: "Права токена из ALL_PERMISSIONS или ['*']",
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  scopes!: string[];

  @ApiPropertyOptional({ description: 'ISO-дата истечения' })
  @IsOptional()
  @IsString()
  expiresAt?: string;
}

export class CreateWebhookDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty()
  @IsUrl({
    require_tld: false,
    protocols: ['http', 'https'],
    require_protocol: true,
  })
  @MaxLength(2000)
  url!: string;

  @ApiPropertyOptional({ type: [String], description: 'События или ["*"]' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  events?: string[];

  @ApiProperty({ description: 'Секрет HMAC (мин. 16 символов)' })
  @IsString()
  @MaxLength(200)
  secret!: string;
}

export class UpdateWebhookDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({
    require_tld: false,
    protocols: ['http', 'https'],
    require_protocol: true,
  })
  @MaxLength(2000)
  url?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  events?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  secret?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class BrandingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({ description: 'Основной цвет, например #2563eb' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  primaryColor?: string;
}

export class RetentionDto {
  @ApiPropertyOptional({
    description: 'Дней хранения событий кампаний (1..3650)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  eventsDays?: number;

  @ApiPropertyOptional({ description: 'Дней хранения аудита (1..3650)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  auditDays?: number;

  @ApiPropertyOptional({
    description: 'Дней хранения захваченных значений форм (1..365)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  credentialsDays?: number;
}

export class TrainingSettingsDto {
  @ApiPropertyOptional({
    description: 'URL внешнего курса обучения (http/https) или пустая строка',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  courseUrl?: string;
}

export class PostCampaignNotificationDto {
  @ApiPropertyOptional({ description: 'Тема письма после завершения кампании' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  subject?: string;

  @ApiPropertyOptional({
    description:
      'HTML-тело письма; поддерживает {{firstName}}, {{lastName}}, {{campaignName}}, {{trainingCourseUrl}}, {{courseButton}}',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  bodyHtml?: string;
}

export class UpdateSettingsDto {
  @ApiPropertyOptional({ type: BrandingDto })
  @IsOptional()
  @IsObject()
  branding?: BrandingDto;

  @ApiPropertyOptional({ type: RetentionDto })
  @IsOptional()
  @IsObject()
  retention?: RetentionDto;

  @ApiPropertyOptional({ type: TrainingSettingsDto })
  @IsOptional()
  @IsObject()
  training?: TrainingSettingsDto;

  @ApiPropertyOptional({ type: PostCampaignNotificationDto })
  @IsOptional()
  @IsObject()
  postCampaignNotification?: PostCampaignNotificationDto;
}
