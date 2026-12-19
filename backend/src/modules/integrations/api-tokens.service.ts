import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import {
  ALL_PERMISSIONS,
  hasPermission,
  isKnownPermission,
  Principal,
} from '../auth/permissions';
import { CreateApiTokenDto } from './dto/integrations.dto';

@Injectable()
export class ApiTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  list() {
    return this.prisma.apiToken.findMany({
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        createdBy: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(dto: CreateApiTokenDto, principal: Principal, ip?: string) {
    const uniqueScopes = [...new Set(dto.scopes)];
    for (const scope of uniqueScopes) {
      if (scope === '*') {
        if (!hasPermission(principal, 'users:manage')) {
          throw new BadRequestException(
            'Только администратор может выпустить токен с полными правами',
          );
        }
        continue;
      }
      if (!isKnownPermission(scope))
        throw new BadRequestException(`Неизвестное право: ${scope}`);
      if (!hasPermission(principal, scope)) {
        throw new BadRequestException(
          `Нельзя выдать право, которого нет у вас: ${scope}`,
        );
      }
    }
    let expiresAt: Date | undefined;
    if (dto.expiresAt) {
      expiresAt = new Date(dto.expiresAt);
      if (
        Number.isNaN(expiresAt.getTime()) ||
        expiresAt.getTime() <= Date.now()
      ) {
        throw new BadRequestException('expiresAt должна быть датой в будущем');
      }
    }
    const prefix = `hmf_${randomBytes(4).toString('hex')}`;
    const token = `${prefix}.${randomBytes(32).toString('hex')}`;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const record = await this.prisma.apiToken.create({
      data: {
        name: dto.name.trim(),
        prefix,
        tokenHash,
        scopes: uniqueScopes,
        createdBy: principal.id.startsWith('api-token:') ? null : principal.id,
        expiresAt,
      },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        expiresAt: true,
        createdAt: true,
      },
    });
    await this.auth.audit(
      principal.authType === 'session' ? principal.id : null,
      'apikey.created',
      'ApiToken',
      record.id,
      { name: record.name, scopes: record.scopes },
      ip,
    );
    // Токен показывается один раз — в БД хранится только SHA-256.
    return { ...record, token, availablePermissions: ALL_PERMISSIONS };
  }

  async revoke(id: string, actorId: string, ip?: string) {
    const existing = await this.prisma.apiToken.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Токен не найден');
    if (!existing.revokedAt) {
      await this.prisma.apiToken.update({
        where: { id },
        data: { revokedAt: new Date() },
      });
      await this.auth.audit(
        actorId,
        'apikey.revoked',
        'ApiToken',
        id,
        { name: existing.name },
        ip,
      );
    }
    return { ok: true };
  }
}
