import { Module } from '@nestjs/common';
import { PagesController } from './pages.controller';
import { PublicPagesController } from './public-pages.controller';
import { PagesService } from './pages.service';
import { PagesArchiveService } from './archive.service';
import { ScreenshotService } from './screenshot.service';
import { EventsModule } from '../events/events.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [EventsModule, AuthModule],
  controllers: [PagesController, PublicPagesController],
  providers: [PagesService, ScreenshotService, PagesArchiveService],
  exports: [PagesService],
})
export class PagesModule {}
