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
import { UsersService } from './users.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Permissions('users:read')
  @Get()
  list() {
    return this.users.list();
  }

  @Permissions('users:read')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.users.get(id);
  }

  @Permissions('users:manage')
  @Post()
  create(
    @Body() dto: CreateUserDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.users.create(dto, req.user.id, req.ip);
  }

  @Permissions('users:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.users.update(id, dto, req.user.id, req.ip);
  }

  @Permissions('users:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.users.remove(id, req.user.id, req.ip);
  }

  @Permissions('users:manage')
  @Post(':id/reset-password')
  resetPassword(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.users.createPasswordReset(id, req.user.id, req.ip);
  }

  @Permissions('users:manage')
  @Post(':id/reset-totp')
  resetTotp(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.users.resetTotp(id, req.user.id, req.ip);
  }
}
