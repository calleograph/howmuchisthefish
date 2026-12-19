import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { ApiTokensService } from './api-tokens.service';
import { CreateApiTokenDto } from './dto/integrations.dto';

@ApiTags('api-tokens')
@ApiBearerAuth()
@Controller('api-tokens')
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Permissions('apikeys:manage')
  @Get()
  list() {
    return this.tokens.list();
  }

  @Permissions('apikeys:manage')
  @Post()
  create(
    @Body() dto: CreateApiTokenDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.tokens.create(dto, req.user, req.ip);
  }

  @Permissions('apikeys:manage')
  @Delete(':id')
  revoke(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.tokens.revoke(id, req.user.id, req.ip);
  }
}
