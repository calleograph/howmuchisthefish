import { Module } from '@nestjs/common';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignSchedulerService } from './campaign-scheduler.service';
import { MailerModule } from '../mailer/mailer.module';
import { MaintenanceModule } from '../admin/maintenance/maintenance.module';

@Module({
  imports: [MailerModule, MaintenanceModule],
  controllers: [CampaignsController],
  providers: [CampaignsService, CampaignSchedulerService],
  exports: [CampaignsService],
})
export class CampaignsModule {}
