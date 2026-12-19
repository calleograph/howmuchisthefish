import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import {
  CreateWarningTemplateDto,
  UpdateWarningTemplateDto,
} from './dto/warning.dto';
import { DEFAULT_WARNING_TEMPLATE } from './warning-default';

@Injectable()
export class WarningsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  /** Гарантирует наличие шаблона по умолчанию (например, после очистки БД в e2e). */
  async ensureDefault() {
    const existing = await this.prisma.warningTemplate.findFirst({
      where: { isDefault: true },
      select: { id: true },
    });
    if (existing) return;
    await this.prisma.warningTemplate.upsert({
      where: { id: DEFAULT_WARNING_TEMPLATE.id },
      update: { isDefault: true, isArchived: false },
      create: { ...DEFAULT_WARNING_TEMPLATE },
    });
  }

  async list() {
    await this.ensureDefault();
    return this.prisma.warningTemplate.findMany({
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async get(id: string) {
    const row = await this.prisma.warningTemplate.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Шаблон предупреждения не найден');
    return row;
  }

  async getDefault() {
    await this.ensureDefault();
    const row = await this.prisma.warningTemplate.findFirst({
      where: { isDefault: true, isArchived: false },
      orderBy: { updatedAt: 'desc' },
    });
    return (
      row ?? {
        ...DEFAULT_WARNING_TEMPLATE,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    );
  }

  async create(dto: CreateWarningTemplateDto, actorId: string, ip?: string) {
    if (dto.isDefault) {
      await this.prisma.warningTemplate.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
    }
    const created = await this.prisma.warningTemplate.create({
      data: {
        name: dto.name.trim(),
        title: dto.title.trim(),
        bodyHtml: dto.bodyHtml,
        isDefault: dto.isDefault ?? false,
      },
    });
    await this.auth.audit(
      actorId,
      'warning_template.created',
      'WarningTemplate',
      created.id,
      { name: created.name },
      ip,
    );
    return created;
  }

  async update(
    id: string,
    dto: UpdateWarningTemplateDto,
    actorId: string,
    ip?: string,
  ) {
    const current = await this.get(id);
    if (dto.isDefault === true) {
      await this.prisma.warningTemplate.updateMany({
        where: { isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }
    if (dto.isArchived === true && current.isDefault) {
      throw new BadRequestException('Нельзя архивировать шаблон по умолчанию');
    }
    const updated = await this.prisma.warningTemplate.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.bodyHtml !== undefined ? { bodyHtml: dto.bodyHtml } : {}),
        ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        ...(dto.isArchived !== undefined ? { isArchived: dto.isArchived } : {}),
      },
    });
    await this.auth.audit(
      actorId,
      'warning_template.updated',
      'WarningTemplate',
      id,
      { name: updated.name },
      ip,
    );
    return updated;
  }

  async remove(id: string, actorId: string, ip?: string) {
    const current = await this.get(id);
    if (current.isDefault) {
      throw new BadRequestException(
        'Нельзя удалить шаблон по умолчанию — назначьте другой шаблон основным',
      );
    }
    await this.prisma.warningTemplate.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'warning_template.deleted',
      'WarningTemplate',
      id,
      { name: current.name },
      ip,
    );
    return { ok: true };
  }
}
