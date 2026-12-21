import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { copyFile, mkdir, unlink, writeFile } from 'fs/promises';
import { basename, join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { MjmlRenderService } from './mjml-render.service';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/template.dto';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function sanitizeFileName(name: string): string {
  const cleaned = basename(name || 'attachment')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned || 'attachment';
}

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mjml: MjmlRenderService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
  ) {}

  private attachmentsDir() {
    return join(
      this.config.get<string>('STORAGE_ROOT', '/data/storage'),
      'attachments',
    );
  }

  list(includeArchived = false) {
    return this.prisma.mailTemplate.findMany({
      where: includeArchived ? {} : { isArchived: false },
      orderBy: { updatedAt: 'desc' },
      include: { attachments: true },
    });
  }

  async get(id: string) {
    const template = await this.prisma.mailTemplate.findUnique({
      where: { id },
      include: { attachments: true },
    });
    if (!template) throw new NotFoundException('Шаблон не найден');
    return template;
  }

  async create(dto: CreateTemplateDto) {
    const htmlCache = await this.mjml.compileOrThrow(dto.mjmlSource);
    const variables =
      dto.variables ?? this.mjml.extractVariables(dto.mjmlSource);
    return this.prisma.mailTemplate.create({
      data: {
        name: dto.name,
        subject: dto.subject,
        mjmlSource: dto.mjmlSource,
        htmlCache,
        variables,
      },
    });
  }

  async update(id: string, dto: UpdateTemplateDto) {
    const existing = await this.get(id);
    const hasMjml = dto.mjmlSource !== undefined;
    const mjmlSource = hasMjml ? dto.mjmlSource! : existing.mjmlSource;
    const htmlCache = hasMjml
      ? await this.mjml.compileOrThrow(mjmlSource)
      : existing.htmlCache;
    const variables =
      dto.variables ??
      (hasMjml ? this.mjml.extractVariables(mjmlSource) : undefined);

    return this.prisma.mailTemplate.update({
      where: { id },
      data: {
        name: dto.name,
        subject: dto.subject,
        mjmlSource: dto.mjmlSource,
        htmlCache,
        ...(variables ? { variables } : {}),
        ...(dto.isArchived !== undefined ? { isArchived: dto.isArchived } : {}),
      },
    });
  }

  async duplicate(id: string, actorId?: string, ip?: string) {
    const existing = await this.get(id);
    const copy = await this.prisma.mailTemplate.create({
      data: {
        name: `${existing.name} (копия)`,
        subject: existing.subject,
        mjmlSource: existing.mjmlSource,
        htmlCache: existing.htmlCache,
        variables: existing.variables as never,
      },
    });
    const dir = this.attachmentsDir();
    await mkdir(dir, { recursive: true });
    for (const att of existing.attachments ?? []) {
      const newPath = `attachments/${randomUUID()}`;
      try {
        await copyFile(
          join(
            this.config.get<string>('STORAGE_ROOT', '/data/storage'),
            att.storagePath,
          ),
          join(
            this.config.get<string>('STORAGE_ROOT', '/data/storage'),
            newPath,
          ),
        );
        await this.prisma.templateAttachment.create({
          data: {
            templateId: copy.id,
            name: att.name,
            mime: att.mime,
            sizeBytes: att.sizeBytes,
            storagePath: newPath,
          },
        });
      } catch {
        // файл вложения мог быть удалён вручную — копия шаблона остаётся без него
      }
    }
    if (actorId)
      await this.auth.audit(
        actorId,
        'template.duplicated',
        'MailTemplate',
        copy.id,
        { sourceId: id },
        ip,
      );
    return copy;
  }

  async archive(id: string) {
    await this.get(id);
    return this.prisma.mailTemplate.update({
      where: { id },
      data: { isArchived: true },
    });
  }

  async preview(
    id: string,
    sampleData: Record<string, string> = {},
    mjmlSourceOverride?: string,
  ) {
    const template = await this.get(id);
    return this.mjml.renderWithData(
      mjmlSourceOverride ?? template.mjmlSource,
      sampleData,
    );
  }

  // ---------- Вложения шаблонов (ADR-0011) ----------

  async addAttachment(
    templateId: string,
    file: {
      originalname: string;
      mimetype?: string;
      buffer: Buffer;
      size: number;
    },
    actorId: string,
    ip?: string,
  ) {
    await this.get(templateId);
    if (!file?.buffer?.length) throw new BadRequestException('Файл не передан');
    if (
      file.size > MAX_ATTACHMENT_BYTES ||
      file.buffer.length > MAX_ATTACHMENT_BYTES
    ) {
      throw new BadRequestException('Вложение больше 10 МБ');
    }
    const dir = this.attachmentsDir();
    await mkdir(dir, { recursive: true });
    const storagePath = `attachments/${randomUUID()}`;
    await writeFile(
      join(
        this.config.get<string>('STORAGE_ROOT', '/data/storage'),
        storagePath,
      ),
      file.buffer,
    );
    const created = await this.prisma.templateAttachment.create({
      data: {
        templateId,
        name: sanitizeFileName(file.originalname),
        mime: (file.mimetype || 'application/octet-stream').slice(0, 120),
        sizeBytes: file.buffer.length,
        storagePath,
      },
    });
    await this.auth.audit(
      actorId,
      'template.attachment_added',
      'TemplateAttachment',
      created.id,
      { templateId, name: created.name, sizeBytes: created.sizeBytes },
      ip,
    );
    return created;
  }

  listAttachments(templateId: string) {
    return this.prisma.templateAttachment.findMany({
      where: { templateId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getAttachmentForDownload(templateId: string, attachmentId: string) {
    const attachment = await this.prisma.templateAttachment.findFirst({
      where: { id: attachmentId, templateId },
    });
    if (!attachment) throw new NotFoundException('Вложение не найдено');
    return {
      attachment,
      absolutePath: join(
        this.config.get<string>('STORAGE_ROOT', '/data/storage'),
        attachment.storagePath,
      ),
    };
  }

  async removeAttachment(
    templateId: string,
    attachmentId: string,
    actorId: string,
    ip?: string,
  ) {
    const attachment = await this.prisma.templateAttachment.findFirst({
      where: { id: attachmentId, templateId },
    });
    if (!attachment) throw new NotFoundException('Вложение не найдено');
    await this.prisma.templateAttachment.delete({
      where: { id: attachmentId },
    });
    await unlink(
      join(
        this.config.get<string>('STORAGE_ROOT', '/data/storage'),
        attachment.storagePath,
      ),
    ).catch(() => undefined);
    await this.auth.audit(
      actorId,
      'template.attachment_removed',
      'TemplateAttachment',
      attachmentId,
      { templateId, name: attachment.name },
      ip,
    );
    return { ok: true };
  }
}
