import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { BlocklistService } from './blocklist.service';

export class AddBlocklistDto {
  @ApiProperty()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class BulkBlocklistDto {
  @ApiProperty({
    description:
      'Email-адреса через пробел, запятую, точку с запятой или перенос строки',
  })
  @IsString()
  @MaxLength(200_000)
  text!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

@ApiTags('blocklist')
@ApiBearerAuth()
@Controller('blocklist')
export class BlocklistController {
  constructor(private readonly blocklist: BlocklistService) {}

  @Permissions('campaigns:read')
  @Get()
  list(@Query('search') search?: string) {
    return this.blocklist.list(search);
  }

  @Permissions('campaigns:manage')
  @Post()
  add(@Body() dto: AddBlocklistDto, @Req() req: Request & { user: Principal }) {
    return this.blocklist.add(dto.email, dto.reason, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post('bulk')
  addBulk(
    @Body() dto: BulkBlocklistDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.blocklist.addBulk(dto.text, dto.reason, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.blocklist.remove(id, req.user.id, req.ip);
  }
}
