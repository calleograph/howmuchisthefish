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

export interface TrainingSettings {
  courseUrl: string;
}

export interface PostCampaignSettings {
  subject: string;
  bodyHtml: string;
}

export const DEFAULT_TRAINING: TrainingSettings = { courseUrl: '' };

export const DEFAULT_POST_CAMPAIGN_NOTIFICATION: PostCampaignSettings = {
  subject: 'Вы участвовали в тестовой фишинговой кампании',
  bodyHtml:
    '<p>Здравствуйте, {{firstName}}!</p>' +
    '<p>Вы участвовали в учебной кампании «{{campaignName}}» и ввели учётные данные на тестовой фишинговой странице.</p>' +
    '<p><strong>Немедленно смените пароль</strong> в сервисе, от имени которого было отправлено письмо, с другого доверенного устройства. Если этот пароль использовался в других сервисах — смените его и там.</p>' +
    '<ul><li>Включите двухфакторную аутентификацию (MFA).</li><li>Сообщите о письме в службу информационной безопасности.</li><li>Пройдите короткий курс обучения.</li></ul>' +
    '<p>{{courseButton}}</p>' +
    '<p>Это была учебная проверка бдительности — данные не использовались против вас.</p>',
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

  async getTraining(): Promise<TrainingSettings> {
    const row = await this.prisma.setting.findUnique({
      where: { key: 'training' },
    });
    return {
      ...DEFAULT_TRAINING,
      ...((row?.value as Partial<TrainingSettings>) ?? {}),
    };
  }

  async getPostCampaignNotification(): Promise<PostCampaignSettings> {
    const row = await this.prisma.setting.findUnique({
      where: { key: 'postCampaignNotification' },
    });
    return {
      ...DEFAULT_POST_CAMPAIGN_NOTIFICATION,
      ...((row?.value as Partial<PostCampaignSettings>) ?? {}),
    };
  }

  getPublic() {
    return this.getBranding();
  }

  async getAdmin() {
    return {
      branding: await this.getBranding(),
      retention: await this.getRetention(),
      training: await this.getTraining(),
      postCampaignNotification: await this.getPostCampaignNotification(),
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
    if (dto.training) {
      const next = { ...(await this.getTraining()), ...dto.training };
      const raw = (next.courseUrl ?? '').trim();
      if (raw) {
        try {
          const url = new URL(raw);
          if (url.protocol !== 'http:' && url.protocol !== 'https:')
            throw new Error('protocol');
        } catch {
          throw new BadRequestException('courseUrl должен быть http(s) URL');
        }
      }
      next.courseUrl = raw;
      await this.prisma.setting.upsert({
        where: { key: 'training' },
        create: { key: 'training', value: next as never },
        update: { value: next as never },
      });
    }
    if (dto.postCampaignNotification) {
      const next = {
        ...(await this.getPostCampaignNotification()),
        ...dto.postCampaignNotification,
      };
      if (!next.subject?.trim()) {
        throw new BadRequestException('Тема уведомления не может быть пустой');
      }
      if (!next.bodyHtml?.trim()) {
        throw new BadRequestException('Текст уведомления не может быть пустым');
      }
      await this.prisma.setting.upsert({
        where: { key: 'postCampaignNotification' },
        create: { key: 'postCampaignNotification', value: next as never },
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
