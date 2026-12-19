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
import { TrainingService } from './training.service';
import {
  CreateTrainingCourseDto,
  UpdateTrainingCourseDto,
} from './dto/training.dto';

@ApiTags('training')
@ApiBearerAuth()
@Controller('training-courses')
export class TrainingController {
  constructor(private readonly training: TrainingService) {}

  @Permissions('content:read')
  @Get()
  list() {
    return this.training.list();
  }

  @Permissions('content:read')
  @Get(':id')
  get(@Param('id') id: string) {
    return this.training.get(id);
  }

  @Permissions('content:manage')
  @Post()
  create(
    @Body() dto: CreateTrainingCourseDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.training.create(dto, req.user.id, req.ip);
  }

  @Permissions('content:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateTrainingCourseDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.training.update(id, dto, req.user.id, req.ip);
  }

  @Permissions('content:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.training.remove(id, req.user.id, req.ip);
  }
}
