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
import { WarningsService } from './warnings.service';
import {
  CreateWarningTemplateDto,
  UpdateWarningTemplateDto,
} from './dto/warning.dto';

@ApiTags('warning-templates')
@ApiBearerAuth()
@Controller('warning-templates')
export class WarningsController {
  constructor(private readonly warnings: WarningsService) {}

  @Permissions('content:read')
  @Get()
  list() {
    return this.warnings.list();
  }

  @Permissions('content:read')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.warnings.get(id);
  }

  @Permissions('content:manage')
  @Post()
  create(
    @Body() dto: CreateWarningTemplateDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.warnings.create(dto, req.user.id, req.ip);
  }

  @Permissions('content:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateWarningTemplateDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.warnings.update(id, dto, req.user.id, req.ip);
  }

  @Permissions('content:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.warnings.remove(id, req.user.id, req.ip);
  }
}
