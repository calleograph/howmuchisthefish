import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { assertPasswordPolicy } from '../auth/password-policy';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';

const PUBLIC_USER_FIELDS = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  isActive: true,
  mfaEnabled: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  list() {
    return this.prisma.user.findMany({
      select: {
        ...PUBLIC_USER_FIELDS,
        _count: { select: { sessions: { where: { revokedAt: null } } } },
      },
      orderBy: [{ createdAt: 'asc' }],
    });
  }

  async get(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: PUBLIC_USER_FIELDS,
    });
    if (!user) throw new NotFoundException('Пользователь не найден');
    return user;
  }

  async create(dto: CreateUserDto, actorId: string, ip?: string) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing)
      throw new ConflictException('Пользователь с таким email уже существует');
    if (dto.password) assertPasswordPolicy(dto.password, 'Пароль');
    const passwordHash = dto.password
      ? await bcrypt.hash(dto.password, 12)
      : null;
    const user = await this.prisma.user.create({
      data: {
        email,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        role: dto.role,
        passwordHash,
      },
      select: PUBLIC_USER_FIELDS,
    });
    await this.auth.audit(
      actorId,
      'users.create',
      'User',
      user.id,
      { email, role: dto.role },
      ip,
    );
    if (!dto.password) {
      const { resetUrl, expiresAt } = await this.auth.createResetLink(
        user.id,
        actorId,
        { ip },
      );
      return { ...user, resetUrl, resetExpiresAt: expiresAt };
    }
    return user;
  }

  async update(id: string, dto: UpdateUserDto, actorId: string, ip?: string) {
    const current = await this.prisma.user.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Пользователь не найден');
    if (id === actorId && dto.isActive === false) {
      throw new BadRequestException(
        'Нельзя отключить собственную учётную запись',
      );
    }
    if (id === actorId && dto.role && dto.role !== current.role) {
      throw new BadRequestException('Нельзя изменить собственную роль');
    }
    const losesAdmin =
      current.role === 'ADMIN' &&
      current.isActive &&
      ((dto.role && dto.role !== 'ADMIN') || dto.isActive === false);
    if (losesAdmin) {
      const otherAdmins = await this.prisma.user.count({
        where: { role: 'ADMIN', isActive: true, id: { not: id } },
      });
      if (otherAdmins === 0)
        throw new BadRequestException(
          'Должен остаться хотя бы один активный администратор',
        );
    }
    const user = await this.prisma.user.update({
      where: { id },
      data: {
        firstName: dto.firstName?.trim(),
        lastName: dto.lastName?.trim(),
        role: dto.role,
        isActive: dto.isActive,
      },
      select: PUBLIC_USER_FIELDS,
    });
    if (losesAdmin || (dto.isActive === false && current.isActive)) {
      await this.auth.revokeAllSessionsForUser(
        id,
        dto.isActive === false ? 'deactivated' : 'role_changed',
      );
      if (dto.isActive === false) {
        await this.prisma.apiToken.updateMany({
          where: { createdBy: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    }
    await this.auth.audit(actorId, 'users.update', 'User', id, { ...dto }, ip);
    return user;
  }

  async remove(id: string, actorId: string, ip?: string) {
    if (id === actorId)
      throw new BadRequestException(
        'Нельзя удалить собственную учётную запись',
      );
    const current = await this.prisma.user.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Пользователь не найден');
    if (current.role === 'ADMIN' && current.isActive) {
      const otherAdmins = await this.prisma.user.count({
        where: { role: 'ADMIN', isActive: true, id: { not: id } },
      });
      if (otherAdmins === 0)
        throw new BadRequestException(
          'Нельзя удалить последнего администратора',
        );
    }
    await this.auth.revokeAllSessionsForUser(id, 'deleted');
    await this.prisma.apiToken.updateMany({
      where: { createdBy: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.prisma.user.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'users.delete',
      'User',
      id,
      { email: current.email },
      ip,
    );
    return { ok: true };
  }

  async createPasswordReset(id: string, actorId: string, ip?: string) {
    await this.get(id);
    return this.auth.createResetLink(id, actorId, { ip });
  }

  async resetTotp(id: string, actorId: string, ip?: string) {
    await this.get(id);
    await this.prisma.user.update({
      where: { id },
      data: { mfaEnabled: false, mfaSecret: null },
    });
    await this.auth.revokeAllSessionsForUser(id, 'totp_reset');
    await this.auth.audit(actorId, 'users.reset_totp', 'User', id, null, ip);
    return { ok: true };
  }
}
