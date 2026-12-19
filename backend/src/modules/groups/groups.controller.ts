import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/permissions.decorator';
import { GroupsService } from './groups.service';
import { CreateGroupDto, UpdateGroupDto } from './dto/group.dto';

@ApiTags('groups')
@ApiBearerAuth()
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @Permissions('employees:read')
  list() {
    return this.groups.list();
  }

  @Get(':id')
  @Permissions('employees:read')
  get(@Param('id') id: string) {
    return this.groups.get(id);
  }

  @Get(':id/users')
  @Permissions('employees:read')
  members(@Param('id') id: string) {
    return this.groups.members(id);
  }

  @Permissions('employees:manage')
  @Post()
  create(@Body() dto: CreateGroupDto) {
    return this.groups.create(dto);
  }

  @Permissions('employees:manage')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateGroupDto) {
    return this.groups.update(id, dto);
  }

  @Permissions('employees:manage')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.groups.remove(id);
  }
}
