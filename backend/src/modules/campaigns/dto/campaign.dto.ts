import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export enum SegmentConditionDto {
  EMAIL_OPENED = 'EMAIL_OPENED',
  LINK_CLICKED = 'LINK_CLICKED',
  FORM_SUBMITTED = 'FORM_SUBMITTED',
  NOT_OPENED = 'NOT_OPENED',
}

export class PostActionDto {
  @ApiPropertyOptional({ enum: ['click', 'submit', 'any'] })
  @IsOptional()
  @IsIn(['click', 'submit', 'any'])
  trigger?: 'click' | 'submit' | 'any';

  @ApiProperty({
    enum: ['redirect', 'training', 'warning', 'blocklist', 'tag'],
  })
  @IsIn(['redirect', 'training', 'warning', 'blocklist', 'tag'])
  type!: 'redirect' | 'training' | 'warning' | 'blocklist' | 'tag';

  @ApiPropertyOptional({ description: 'URL для type=redirect (http/https)' })
  @IsOptional()
  @IsUrl({
    require_tld: false,
    protocols: ['http', 'https'],
    require_protocol: true,
  })
  @MaxLength(2000)
  url?: string;

  @ApiPropertyOptional({
    description: 'ID обучающей страницы для type=training',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  courseId?: string;

  @ApiPropertyOptional({ description: 'Тег сотрудника для type=tag' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  tag?: string;
}

export class AudienceDto {
  @ApiProperty({ enum: ['all', 'selected'] })
  @IsIn(['all', 'selected'])
  mode!: 'all' | 'selected';

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  includedGroupIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  includedUserIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludedGroupIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludedUserIds?: string[];
}

export class SendWindowDto {
  @ApiProperty({ type: [Number], description: 'Дни недели: 1 = пн … 7 = вс' })
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];

  @ApiProperty({ description: 'Начало окна, HH:MM' })
  @IsString()
  @MaxLength(5)
  timeFrom!: string;

  @ApiProperty({ description: 'Конец окна, HH:MM' })
  @IsString()
  @MaxLength(5)
  timeTo!: string;

  @ApiProperty({ description: 'Часовой пояс IANA, например Europe/Moscow' })
  @IsString()
  @MaxLength(64)
  timezone!: string;
}

export class SegmentTargetDto {
  @ApiProperty({ description: 'ID кампании-источника' })
  @IsUUID()
  sourceCampaignId!: string;

  @ApiProperty({ enum: SegmentConditionDto })
  @IsEnum(SegmentConditionDto)
  condition!: SegmentConditionDto;
}

export class RandomTargetDto {
  @ApiProperty({ description: 'Сколько случайных сотрудников выбрать' })
  @IsInt()
  @Min(1)
  @Max(10000)
  count!: number;

  @ApiPropertyOptional({ description: 'Ограничить выборку этой группой' })
  @IsOptional()
  @IsUUID()
  groupId?: string;
}

export class CreateCampaignDto {
  @ApiProperty()
  @IsString()
  @MaxLength(200)
  name!: string;

  @ApiProperty()
  @IsUUID()
  templateId!: string;

  @ApiProperty()
  @IsUUID()
  pageId!: string;

  @ApiProperty()
  @IsUUID()
  smtpConfigId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  trainingCourseId?: string;

  @ApiPropertyOptional({ type: [PostActionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PostActionDto)
  postActions?: PostActionDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  employeeIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  groupIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Исключаемые сотрудники',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeEmployeeIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Исключаемые группы (с потомками)',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeGroupIds?: string[];

  @ApiPropertyOptional({ type: SegmentTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentTargetDto)
  segment?: SegmentTargetDto;

  @ApiPropertyOptional({ type: RandomTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RandomTargetDto)
  random?: RandomTargetDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  sendRateLimit?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedDomains?: string[];

  @ApiPropertyOptional({
    type: AudienceDto,
    description:
      'Расширенная аудитория include/exclude (несовместима с employeeIds/groupIds/segment/random)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AudienceDto)
  audience?: AudienceDto;

  @ApiPropertyOptional({
    type: SendWindowDto,
    description: 'Окно рассылки по дням недели и времени',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SendWindowDto)
  sendWindow?: SendWindowDto;

  @ApiPropertyOptional({
    description:
      'Внешний URL курса обучения (переопределяет глобальную настройку)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  trainingCourseUrl?: string | null;

  @ApiPropertyOptional({ description: 'ID шаблона страницы предупреждения' })
  @IsOptional()
  @IsUUID()
  warningTemplateId?: string | null;

  @ApiPropertyOptional({
    description: 'Отправлять пост-кампанийное уведомление (по умолчанию true)',
  })
  @IsOptional()
  @IsBoolean()
  postCampaignNotify?: boolean;

  @ApiPropertyOptional({
    enum: ['SUBMITTED', 'CLICKED'],
    description: 'Кому отправлять пост-кампанийное письмо',
  })
  @IsOptional()
  @IsIn(['SUBMITTED', 'CLICKED'])
  postCampaignAudience?: 'SUBMITTED' | 'CLICKED';
}

export class UpdateCampaignDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  templateId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  pageId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  smtpConfigId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  trainingCourseId?: string;

  @ApiPropertyOptional({ type: [PostActionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PostActionDto)
  postActions?: PostActionDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  employeeIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  groupIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeEmployeeIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeGroupIds?: string[];

  @ApiPropertyOptional({ type: SegmentTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentTargetDto)
  segment?: SegmentTargetDto;

  @ApiPropertyOptional({ type: RandomTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RandomTargetDto)
  random?: RandomTargetDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  sendRateLimit?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedDomains?: string[];

  @ApiPropertyOptional({ type: AudienceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AudienceDto)
  audience?: AudienceDto | null;

  @ApiPropertyOptional({ type: SendWindowDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SendWindowDto)
  sendWindow?: SendWindowDto | null;

  @ApiPropertyOptional({
    description:
      'Внешний URL курса обучения (null/пусто — использовать глобальный)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  trainingCourseUrl?: string | null;

  @ApiPropertyOptional({ description: 'ID шаблона страницы предупреждения' })
  @IsOptional()
  @IsUUID()
  warningTemplateId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  postCampaignNotify?: boolean;

  @ApiPropertyOptional({ enum: ['SUBMITTED', 'CLICKED'] })
  @IsOptional()
  @IsIn(['SUBMITTED', 'CLICKED'])
  postCampaignAudience?: 'SUBMITTED' | 'CLICKED';
}

export class ScheduleCampaignDto {
  @ApiProperty({ description: 'ISO-дата/время запуска' })
  @IsDateString()
  scheduledAt!: string;
}

export class TestSendDto {
  @ApiPropertyOptional({
    description:
      'Кампания: берёт её шаблон, SMTP, цель и ссылки (приоритетнее templateId/smtpConfigId)',
  })
  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  templateId?: string;

  @ApiProperty()
  @IsEmail()
  toAddress!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  smtpConfigId?: string;

  @ApiPropertyOptional({
    description:
      'Страница для тестовой ссылки из мастера (без кампании), открывается без трекинга',
  })
  @IsOptional()
  @IsUUID()
  pageId?: string;
}

export class BulkTargetsDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('4', { each: true })
  employeeIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('4', { each: true })
  groupIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeEmployeeIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  excludeGroupIds?: string[];

  @ApiPropertyOptional({ type: SegmentTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentTargetDto)
  segment?: SegmentTargetDto;

  @ApiPropertyOptional({ type: RandomTargetDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RandomTargetDto)
  random?: RandomTargetDto;
}

export class CreateFollowUpDto {
  @ApiProperty({ enum: ['COMPROMISED', 'SUBMITTED', 'NON_OPENERS', 'ALL'] })
  @IsIn(['COMPROMISED', 'SUBMITTED', 'NON_OPENERS', 'ALL'])
  audience!: 'COMPROMISED' | 'SUBMITTED' | 'NON_OPENERS' | 'ALL';

  @ApiPropertyOptional({
    description: 'Задержка перед созданием, часы (0..720)',
    default: 24,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(720)
  delayHours?: number;

  @ApiPropertyOptional({ enum: ['same', 'empty'], default: 'same' })
  @IsOptional()
  @IsIn(['same', 'empty'])
  contentMode?: 'same' | 'empty';

  @ApiPropertyOptional({
    description: 'Сразу запустить дочернюю кампанию после создания',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  autoStart?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(180)
  name?: string;
}

export class RetryDispatchesDto {
  @ApiProperty({
    description: 'UUID запроса для идемпотентности пакетного повтора',
  })
  @IsUUID('4')
  requestId!: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Конкретные dispatchId; если не указано — все FAILED/UNCERTAIN кампании',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  dispatchIds?: string[];

  @ApiPropertyOptional({ description: 'Комментарий/основание повтора' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  evidence?: string;
}

export class ReconcileDispatchDto {
  @ApiProperty({ enum: ['sent', 'retry'] })
  @IsIn(['sent', 'retry'])
  outcome!: 'sent' | 'retry';

  @ApiProperty({
    description: 'Подтверждение/основание ручной сверки (≥3 символов)',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  evidence!: string;
}
