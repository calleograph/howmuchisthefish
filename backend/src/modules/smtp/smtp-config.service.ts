import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuthService } from '../auth/auth.service';
import {
  CreateSmtpConfigDto,
  UpdateSmtpConfigDto,
} from './dto/smtp-config.dto';

/** Пароль никогда не возвращается клиенту — ни в списке, ни при чтении одной записи. */
function omitPassword<T extends { passwordEnc: string | null }>(config: T) {
  const { passwordEnc, ...rest } = config;
  return { ...rest, hasPassword: !!passwordEnc };
}

/** TLS обязателен; отключение допустимо только для локального Mailpit при SMTP_ALLOW_INSECURE=true (dev). */
export function insecureSmtpAllowed(): boolean {
  return process.env.SMTP_ALLOW_INSECURE === 'true';
}

@Injectable()
export class SmtpConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly auth: AuthService,
  ) {}

  async list() {
    const configs = await this.prisma.smtpConfig.findMany({
      orderBy: { name: 'asc' },
    });
    return configs.map(omitPassword);
  }

  async listIdsExcept(excludeId: string): Promise<string[]> {
    const configs = await this.prisma.smtpConfig.findMany({
      where: { id: { not: excludeId } },
      orderBy: { name: 'asc' },
      select: { id: true },
    });
    return configs.map((c) => c.id);
  }

  async get(id: string) {
    const config = await this.prisma.smtpConfig.findUnique({ where: { id } });
    if (!config) throw new NotFoundException('SMTP-подключение не найдено');
    return config;
  }

  async getSafe(id: string) {
    return omitPassword(await this.get(id));
  }

  private assertTlsPolicy(secure: boolean | undefined) {
    if (secure === false && !insecureSmtpAllowed()) {
      throw new BadRequestException(
        'TLS обязателен для SMTP. Отправка без TLS разрешена только в dev (SMTP_ALLOW_INSECURE=true).',
      );
    }
  }

  async create(dto: CreateSmtpConfigDto, actorId?: string, ip?: string) {
    const secure = dto.secure ?? true;
    this.assertTlsPolicy(secure);
    if (dto.isDefault) {
      await this.prisma.smtpConfig.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
    }
    const created = await this.prisma.smtpConfig.create({
      data: {
        name: dto.name,
        host: dto.host,
        port: dto.port,
        secure,
        username: dto.username,
        passwordEnc: dto.password ? this.crypto.encrypt(dto.password) : null,
        fromAddress: dto.fromAddress,
        maxPerMinute: dto.maxPerMinute ?? null,
        isDefault: dto.isDefault ?? false,
      },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'smtp.created',
        'SmtpConfig',
        created.id,
        { host: dto.host, port: dto.port },
        ip,
      );
    return omitPassword(created);
  }

  async update(
    id: string,
    dto: UpdateSmtpConfigDto,
    actorId?: string,
    ip?: string,
  ) {
    await this.get(id);
    this.assertTlsPolicy(dto.secure);
    if (dto.isDefault) {
      await this.prisma.smtpConfig.updateMany({
        where: { isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }
    const updated = await this.prisma.smtpConfig.update({
      where: { id },
      data: {
        name: dto.name,
        host: dto.host,
        port: dto.port,
        secure: dto.secure,
        username: dto.username,
        fromAddress: dto.fromAddress,
        maxPerMinute: dto.maxPerMinute,
        isDefault: dto.isDefault,
        ...(dto.password
          ? { passwordEnc: this.crypto.encrypt(dto.password) }
          : {}),
      },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'smtp.updated',
        'SmtpConfig',
        id,
        { ...dto, password: undefined },
        ip,
      );
    return omitPassword(updated);
  }

  async remove(id: string, actorId?: string, ip?: string) {
    const config = await this.get(id);
    const used = await this.prisma.campaign.count({
      where: { smtpConfigId: id },
    });
    if (used > 0)
      throw new ConflictException('SMTP-подключение используется кампаниями');
    await this.prisma.smtpConfig.delete({ where: { id } });
    if (actorId)
      await this.auth.audit(
        actorId,
        'smtp.deleted',
        'SmtpConfig',
        id,
        { name: config.name },
        ip,
      );
  }

  private async buildTransport(id: string) {
    const config = await this.get(id);
    const implicitTls = config.port === 465 && config.secure;
    const startTls = config.secure && !implicitTls;
    return nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: implicitTls,
      requireTLS: startTls,
      ignoreTLS: !config.secure,
      auth: config.username
        ? {
            user: config.username,
            pass: config.passwordEnc
              ? this.crypto.decrypt(config.passwordEnc)
              : '',
          }
        : undefined,
      tls: { rejectUnauthorized: true },
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
  }

  async test(id: string, toAddress: string, actorId?: string, ip?: string) {
    const config = await this.get(id);
    const transport = await this.buildTransport(id);
    try {
      await transport.verify();
      await transport.sendMail({
        from: config.fromAddress,
        to: toAddress,
        subject: 'HowMuchIsTheFish — проверка SMTP-подключения',
        text: 'Если вы получили это письмо, SMTP-подключение настроено верно.',
      });
      await this.prisma.smtpConfig.update({
        where: { id },
        data: { lastTestAt: new Date(), lastTestOk: true },
      });
      if (actorId)
        await this.auth.audit(
          actorId,
          'smtp.tested',
          'SmtpConfig',
          id,
          { ok: true },
          ip,
        );
      return { ok: true };
    } catch (err: any) {
      await this.prisma.smtpConfig.update({
        where: { id },
        data: { lastTestAt: new Date(), lastTestOk: false },
      });
      if (actorId)
        await this.auth.audit(
          actorId,
          'smtp.tested',
          'SmtpConfig',
          id,
          { ok: false },
          ip,
        );
      return { ok: false, error: err.message };
    }
  }

  async getTransportForCampaign(smtpConfigId: string) {
    const config = await this.get(smtpConfigId);
    if (!config.secure && !insecureSmtpAllowed()) {
      throw new BadRequestException('SMTP-профиль без TLS запрещён к отправке');
    }
    return this.buildTransport(smtpConfigId);
  }
}
