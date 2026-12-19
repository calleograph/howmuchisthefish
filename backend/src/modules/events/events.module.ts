import { Module } from '@nestjs/common';
import { EventsService } from './events.service';
import { EventsController } from './events.controller';
import { TrackingController } from './tracking.controller';
import { TimelineController } from './timeline.controller';

@Module({
  controllers: [EventsController, TrackingController, TimelineController],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
