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
import { SmtpConfigService } from './smtp-config.service';
import {
  CreateSmtpConfigDto,
  TestSmtpConfigDto,
  UpdateSmtpConfigDto,
} from './dto/smtp-config.dto';

@ApiTags('smtp')
@ApiBearerAuth()
@Controller('smtps')
export class SmtpConfigController {
  constructor(private readonly smtp: SmtpConfigService) {}

  @Permissions('smtp:read')
  @Get()
  list() {
    return this.smtp.list();
  }

  @Permissions('smtp:read')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.smtp.getSafe(id);
  }

  @Permissions('smtp:manage')
  @Post()
  create(
    @Body() dto: CreateSmtpConfigDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.smtp.create(dto, req.user.id, req.ip);
  }

  @Permissions('smtp:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSmtpConfigDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.smtp.update(id, dto, req.user.id, req.ip);
  }

  @Permissions('smtp:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.smtp.remove(id, req.user.id, req.ip);
  }

  @Permissions('smtp:manage')
  @Post(':id/test')
  test(
    @Param('id') id: string,
    @Body() dto: TestSmtpConfigDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.smtp.test(id, dto.toAddress, req.user.id, req.ip);
  }
}
