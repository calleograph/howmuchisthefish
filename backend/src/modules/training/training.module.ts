import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module';
import { TrainingController } from './training.controller';
import { PublicTrainingController } from './public-training.controller';
import { TrainingService } from './training.service';

@Module({
  imports: [EventsModule],
  controllers: [TrainingController, PublicTrainingController],
  providers: [TrainingService],
  exports: [TrainingService],
})
export class TrainingModule {}
