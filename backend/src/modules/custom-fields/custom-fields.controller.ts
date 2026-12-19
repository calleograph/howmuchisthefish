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
import { CustomFieldsService } from './custom-fields.service';
import {
  CreateCustomFieldDto,
  UpdateCustomFieldDto,
} from './dto/custom-field.dto';

@ApiTags('custom-fields')
@ApiBearerAuth()
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(private readonly customFields: CustomFieldsService) {}

  @Get()
  @Permissions('employees:read')
  list() {
    return this.customFields.list();
  }

  @Permissions('employees:manage')
  @Post()
  create(@Body() dto: CreateCustomFieldDto) {
    return this.customFields.create(dto);
  }

  @Permissions('employees:manage')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateCustomFieldDto) {
    return this.customFields.update(id, dto);
  }

  @Permissions('employees:manage')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.customFields.remove(id);
  }
}
