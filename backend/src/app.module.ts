import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './modules/queue/queue.module';
import { CryptoModule } from './modules/crypto/crypto.module';
import { AuditModule } from './modules/audit/audit.module';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { PermissionsGuard } from './modules/auth/permissions.guard';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { EmployeesModule } from './modules/employees/employees.module';
import { GroupsModule } from './modules/groups/groups.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { PagesModule } from './modules/pages/pages.module';
import { DomainsModule } from './modules/domains/domains.module';
import { EventsModule } from './modules/events/events.module';
import { SmtpModule } from './modules/smtp/smtp.module';
import { MailerModule } from './modules/mailer/mailer.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { BlocklistModule } from './modules/blocklist/blocklist.module';
import { TrainingModule } from './modules/training/training.module';
import { ReportsModule } from './modules/reports/reports.module';
import { ReportJobsModule } from './modules/report-jobs/report-jobs.module';
import { CustomFieldsModule } from './modules/custom-fields/custom-fields.module';
import { MaintenanceModule } from './modules/admin/maintenance/maintenance.module';
import { UpdateModule } from './modules/admin/update/update.module';
import { SyncModule } from './modules/sync/sync.module';
import { GeoipModule } from './modules/geoip/geoip.module';
import { WarningsModule } from './modules/warnings/warnings.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        // Структурные JSON-логи без секретов и значений форм (ADR-0003/0004).
        redact: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.body.password',
          'req.body.newPassword',
          'req.body.currentPassword',
          'req.body.totp',
          'req.body.secret',
          'req.body.fields',
          'req.query.token',
        ],
      },
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            ttl: config.get<number>('RATE_LIMIT_TTL_SECONDS', 60) * 1000,
            limit: config.get<number>('RATE_LIMIT_MAX', 100),
          },
        ],
      }),
    }),
    PrismaModule,
    QueueModule,
    CryptoModule,
    AuditModule,
    HealthModule,
    AuthModule,
    UsersModule,
    IntegrationsModule,
    EmployeesModule,
    GroupsModule,
    TemplatesModule,
    PagesModule,
    DomainsModule,
    EventsModule,
    SmtpModule,
    MailerModule,
    CampaignsModule,
    BlocklistModule,
    TrainingModule,
    ReportsModule,
    ReportJobsModule,
    CustomFieldsModule,
    MaintenanceModule,
    UpdateModule,
    SyncModule,
    GeoipModule,
    WarningsModule,
    AnalyticsModule,
  ],
  providers: [
    // Порядок важен: Throttler → JwtAuthGuard (req.user) → PermissionsGuard (deny-by-default).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
