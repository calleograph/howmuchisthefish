import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/permissions.decorator';
import { TemplatesService } from './templates.service';
import {
  CreateTemplateDto,
  PreviewTemplateDto,
  UpdateTemplateDto,
} from './dto/template.dto';

@ApiTags('templates')
@ApiBearerAuth()
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @Permissions('content:read')
  list(@Query('includeArchived') includeArchived?: string) {
    return this.templates.list(includeArchived === 'true');
  }

  @Get(':id')
  @Permissions('content:read')
  get(@Param('id') id: string) {
    return this.templates.get(id);
  }

  @Permissions('content:manage')
  @Post()
  create(@Body() dto: CreateTemplateDto) {
    return this.templates.create(dto);
  }

  @Permissions('content:manage')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateTemplateDto) {
    return this.templates.update(id, dto);
  }

  @Permissions('content:manage')
  @Post(':id/duplicate')
  duplicate(@Param('id') id: string) {
    return this.templates.duplicate(id);
  }

  @Permissions('content:manage')
  @Post(':id/archive')
  archive(@Param('id') id: string) {
    return this.templates.archive(id);
  }

  @Post(':id/preview')
  @Permissions('content:read')
  preview(@Param('id') id: string, @Body() dto: PreviewTemplateDto) {
    return this.templates.preview(id, dto.sampleData);
  }
}
