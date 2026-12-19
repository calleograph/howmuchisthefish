import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module';
import { WarningsController } from './warnings.controller';
import { WarningsService } from './warnings.service';
import { PublicWarningController } from './public-warning.controller';

@Module({
  imports: [EventsModule],
  controllers: [WarningsController, PublicWarningController],
  providers: [WarningsService],
  exports: [WarningsService],
})
export class WarningsModule {}
