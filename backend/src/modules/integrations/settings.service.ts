import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { UpdateSettingsDto } from './dto/integrations.dto';

export interface Branding {
  title: string;
  primaryColor: string;
}

export interface Retention {
  eventsDays: number;
  auditDays: number;
  credentialsDays: number;
}

export const DEFAULT_BRANDING: Branding = {
  title: 'HowMuchIsTheFish',
  primaryColor: '#2563eb',
};
export const DEFAULT_RETENTION: Retention = {
  eventsDays: 365,
  auditDays: 365,
  credentialsDays: 30,
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  async getBranding(): Promise<Branding> {
    const row = await this.prisma.setting.findUnique({
      where: { key: 'branding' },
    });
    return {
      ...DEFAULT_BRANDING,
      ...((row?.value as Partial<Branding>) ?? {}),
    };
  }

  async getRetention(): Promise<Retention> {
    const row = await this.prisma.setting.findUnique({
      where: { key: 'retention' },
    });
    return {
      ...DEFAULT_RETENTION,
      ...((row?.value as Partial<Retention>) ?? {}),
    };
  }

  getPublic() {
    return this.getBranding();
  }

  async getAdmin() {
    return {
      branding: await this.getBranding(),
      retention: await this.getRetention(),
    };
  }

  async update(dto: UpdateSettingsDto, actorId: string, ip?: string) {
    if (dto.branding) {
      const color = dto.branding.primaryColor;
      if (color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(color)) {
        throw new BadRequestException(
          'primaryColor должен быть в формате #RRGGBB',
        );
      }
      const next = { ...(await this.getBranding()), ...dto.branding };
      await this.prisma.setting.upsert({
        where: { key: 'branding' },
        create: { key: 'branding', value: next as never },
        update: { value: next as never },
      });
    }
    if (dto.retention) {
      const next = { ...(await this.getRetention()), ...dto.retention };
      await this.prisma.setting.upsert({
        where: { key: 'retention' },
        create: { key: 'retention', value: next as never },
        update: { value: next as never },
      });
    }
    await this.auth.audit(
      actorId,
      'settings.updated',
      'Setting',
      null,
      { ...dto },
      ip,
    );
    return this.getAdmin();
  }
}
