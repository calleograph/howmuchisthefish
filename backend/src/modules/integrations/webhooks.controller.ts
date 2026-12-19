import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { WebhooksService } from './webhooks.service';
import { CreateWebhookDto, UpdateWebhookDto } from './dto/integrations.dto';

@ApiTags('webhooks')
@ApiBearerAuth()
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Permissions('integrations:read')
  @Get()
  list() {
    return this.webhooks.listEndpoints();
  }

  @Permissions('integrations:read')
  @Get('deliveries')
  deliveries(@Query('limit') limit?: string) {
    return this.webhooks.listDeliveries(Number(limit) || 50);
  }

  @Permissions('integrations:manage')
  @Post()
  create(
    @Body() dto: CreateWebhookDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.webhooks.createEndpoint(dto, req.user.id, req.ip);
  }

  @Permissions('integrations:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateWebhookDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.webhooks.updateEndpoint(id, dto, req.user.id, req.ip);
  }

  @Permissions('integrations:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.webhooks.removeEndpoint(id, req.user.id, req.ip);
  }
}
