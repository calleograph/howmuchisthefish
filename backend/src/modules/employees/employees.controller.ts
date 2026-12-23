import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
  Request,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { EmployeesService } from './employees.service';
import { CsvImportService } from './csv-import.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { BulkAssignGroupDto } from './dto/bulk-assign-group.dto';
import { BulkEmployeeIdsDto } from './dto/bulk-employee-ids.dto';
import { BulkUpdateFieldsDto } from './dto/bulk-update-fields.dto';
import { AuthService } from '../auth/auth.service';

@ApiTags('employees')
@ApiBearerAuth()
@Controller('employees')
export class EmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly csvImport: CsvImportService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @Permissions('employees:read')
  list(
    @Query('search') search?: string,
    @Query('groupId') groupId?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
    @Query('pageSize', new DefaultValuePipe(25), ParseIntPipe) pageSize = 25,
    @Query('isActive') isActive?: string,
    @Query('includeSubgroups') includeSubgroups?: string,
  ) {
    return this.employees.list({
      search,
      groupId,
      isActive,
      includeSubgroups,
      page: Math.max(page, 1),
      pageSize: Math.min(pageSize, 200),
    });
  }

  // Перед :id — иначе Nest принял бы "export.csv" за id сотрудника.
  @Get('export.csv')
  @Permissions('employees:read')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="employees.csv"')
  async exportCsv(
    @Query('search') search: string | undefined,
    @Query('groupId') groupId: string | undefined,
    @Query('isActive') isActive: string | undefined,
    @Query('includeSubgroups') includeSubgroups: string | undefined,
    @Res() res: Response,
    @Request() req: any,
  ) {
    const csv = await this.employees.exportCsv({
      search,
      groupId,
      isActive,
      includeSubgroups,
    });
    await this.auth.audit(
      req.user?.id ?? null,
      'export.employees',
      'Employee',
      null,
      {
        format: 'csv',
        actor: req.user?.email ?? null,
        filters: {
          search: search ?? null,
          groupId: groupId ?? null,
          isActive: isActive ?? null,
          includeSubgroups: includeSubgroups ?? null,
        },
      },
      req.ip,
    );
    res.send(csv);
  }

  @Get(':id')
  @Permissions('employees:read')
  get(@Param('id') id: string) {
    return this.employees.get(id);
  }

  @Get(':id/history')
  @Permissions('employees:read')
  history(@Param('id') id: string) {
    return this.employees.history(id);
  }

  @Permissions('employees:manage')
  @Post()
  create(@Body() dto: CreateEmployeeDto, @Request() req: any) {
    return this.employees.create(dto, req.user?.id ?? null);
  }

  @Permissions('employees:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateEmployeeDto,
    @Request() req: any,
  ) {
    return this.employees.update(id, dto, req.user?.id ?? null);
  }

  @Permissions('employees:manage')
  @Post('bulk/assign-group')
  bulkAssignGroup(@Body() dto: BulkAssignGroupDto) {
    return this.employees.bulkAssignGroup(dto.employeeIds, dto.groupId);
  }

  @Permissions('employees:manage')
  @Post('bulk/deactivate')
  bulkDeactivate(@Body() dto: BulkEmployeeIdsDto, @Request() req: any) {
    return this.employees.bulkDeactivate(dto.employeeIds, req.user?.id ?? null);
  }

  @Permissions('employees:manage')
  @Post('bulk/update-fields')
  bulkUpdateFields(@Body() dto: BulkUpdateFieldsDto, @Request() req: any) {
    const { employeeIds, ...fields } = dto;
    return this.employees.bulkUpdateFields(
      employeeIds,
      fields,
      req.user?.id ?? null,
    );
  }

  // Объявлен ПОСЛЕ bulk/* — иначе POST /employees/bulk/deactivate матчится как :id=bulk.
  @Permissions('employees:manage')
  @Post(':id/deactivate')
  deactivate(@Param('id') id: string, @Request() req: any) {
    return this.employees.deactivate(id, req.user?.id ?? null);
  }

  @Permissions('employees:manage')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'CSV-файл сотрудников (до 10 МБ)',
        },
        syncGroups: {
          type: 'string',
          enum: ['true', 'false'],
          default: 'false',
          description:
            'false — группы из groupNames добавляются к существующим; true — заменяют список групп (только если колонка groupNames есть в файле; пустая ячейка очищает группы)',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 }, // 10MB — защита от чрезмерной загрузки
    }),
  )
  @Post('import-csv')
  importCsv(
    @UploadedFile() file: Express.Multer.File,
    @Body('syncGroups') syncGroups: string | boolean | undefined,
    @Request() req: any,
  ) {
    if (!file) {
      return {
        totalRows: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errors: [{ row: 0, reason: 'Файл не передан' }],
      };
    }
    return this.csvImport.importFromBuffer(file.buffer, req?.user?.id ?? null, {
      syncGroups: syncGroups === true || syncGroups === 'true',
    });
  }
}
