import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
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
  duplicate(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.templates.duplicate(id, req.user.id, req.ip);
  }

  @Permissions('content:manage')
  @Post(':id/archive')
  archive(@Param('id') id: string) {
    return this.templates.archive(id);
  }

  @Post(':id/preview')
  @Permissions('content:read')
  preview(@Param('id') id: string, @Body() dto: PreviewTemplateDto) {
    return this.templates.preview(id, dto.sampleData, dto.mjmlSource);
  }

  @Permissions('content:read')
  @Get(':id/attachments')
  listAttachments(@Param('id') id: string) {
    return this.templates.listAttachments(id);
  }

  @Permissions('content:manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @Post(':id/attachments')
  uploadAttachment(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: Request & { user: Principal },
  ) {
    if (!file) throw new BadRequestException('Файл не передан');
    return this.templates.addAttachment(id, file, req.user.id, req.ip);
  }

  @Permissions('content:read')
  @Get(':id/attachments/:attachmentId/download')
  async downloadAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Res() res: Response,
  ) {
    const { attachment, absolutePath } =
      await this.templates.getAttachmentForDownload(id, attachmentId);
    if (!existsSync(absolutePath))
      throw new NotFoundException('Файл вложения не найден');
    res.setHeader(
      'Content-Type',
      attachment.mime || 'application/octet-stream',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(absolutePath).pipe(res);
  }

  @Permissions('content:manage')
  @Delete(':id/attachments/:attachmentId')
  removeAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.templates.removeAttachment(
      id,
      attachmentId,
      req.user.id,
      req.ip,
    );
  }
}
