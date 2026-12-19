import { Body, Controller, Delete, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../../auth/permissions.decorator';
import { MaintenanceService } from './maintenance.service';
import { PurgeOldRecordsDto } from './dto/purge-old-records.dto';
import { PurgePreviewQueryDto } from './dto/purge-preview-query.dto';

@ApiTags('admin/maintenance')
@ApiBearerAuth()
@Controller('admin/maintenance')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  // Предпросмотр количества записей под удаление — показывается в UI перед
  // тем, как администратор подтвердит необратимую операцию.
  @Permissions('settings:manage')
  @Get('purge-preview')
  async preview(@Query() query: PurgePreviewQueryDto) {
    return {
      count: await this.maintenance.countOldRecords(
        query.target,
        query.olderThanDays,
      ),
    };
  }

  @Permissions('settings:manage')
  @Delete('purge')
  purge(@Body() dto: PurgeOldRecordsDto) {
    return this.maintenance.purgeOldRecords(dto.target, dto.olderThanDays);
  }
}
