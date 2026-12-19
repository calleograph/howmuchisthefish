import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { CreateSyncSourceDto, SyncTreeDto } from './dto/sync-source.dto';
import { UpdateSyncSourceDto } from './dto/sync-source.dto';
import { SyncService } from './sync.service';

@ApiTags('sync')
@ApiBearerAuth()
@Controller('sync-sources')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Permissions('employees:read')
  @Get()
  list() {
    return this.sync.list();
  }

  @Permissions('employees:read')
  @Get(':id/runs')
  runs(@Param('id') id: string) {
    return this.sync.listRuns(id);
  }

  @Permissions('employees:read')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.sync.get(id);
  }

  @Permissions('sync:manage')
  @Post('tree')
  syncTree(
    @Body() dto: SyncTreeDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.sync.syncTree(dto, req.user.id, req.ip);
  }

  @Permissions('sync:manage')
  @Post()
  create(
    @Body() dto: CreateSyncSourceDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.sync.create(dto, req.user.id, req.ip);
  }

  @Permissions('sync:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSyncSourceDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.sync.update(id, dto, req.user.id, req.ip);
  }

  @Permissions('sync:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.sync.remove(id, req.user.id, req.ip);
  }

  @Permissions('sync:manage')
  @Post(':id/run')
  run(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.sync.run(id, req.user.id, req.ip);
  }
}
