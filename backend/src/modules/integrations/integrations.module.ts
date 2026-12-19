import { Global, Module } from '@nestjs/common';
import { ApiTokensController } from './api-tokens.controller';
import { ApiTokensService } from './api-tokens.service';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Global()
@Module({
  controllers: [ApiTokensController, WebhooksController, SettingsController],
  providers: [ApiTokensService, WebhooksService, SettingsService],
  exports: [WebhooksService, SettingsService],
})
export class IntegrationsModule {}
