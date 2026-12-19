import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { SettingsService } from './settings.service';
import { UpdateSettingsDto } from './dto/integrations.dto';

@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get('public')
  publicSettings() {
    return this.settings.getPublic();
  }

  @ApiBearerAuth()
  @Permissions('settings:read')
  @Get()
  getSettings() {
    return this.settings.getAdmin();
  }

  @ApiBearerAuth()
  @Permissions('settings:manage')
  @Put()
  update(
    @Body() dto: UpdateSettingsDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.settings.update(dto, req.user.id, req.ip);
  }
}
