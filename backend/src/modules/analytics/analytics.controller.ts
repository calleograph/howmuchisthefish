import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/permissions.decorator';
import { parsePeriodQuery } from '../../common/period';
import { AnalyticsService } from './analytics.service';

@ApiTags('analytics')
@ApiBearerAuth()
@Permissions('analytics:read')
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('overview')
  overview(@Query('from') from?: string, @Query('to') to?: string) {
    const period = parsePeriodQuery(from, to);
    return this.analytics.overview(period.from, period.to);
  }

  @Get('campaigns/:id')
  campaign(@Param('id') id: string) {
    return this.analytics.campaignDashboard(id);
  }
}
