import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/permissions.decorator';
import { DomainsService } from './domains.service';
import { CreateDomainDto } from './dto/domain.dto';

@ApiTags('domains')
@ApiBearerAuth()
@Controller('domains')
export class DomainsController {
  constructor(private readonly domains: DomainsService) {}

  @Get()
  @Permissions('domains:read')
  list() {
    return this.domains.list();
  }

  @Get('tls-managed')
  @Permissions('domains:read')
  tlsManaged() {
    return { tlsManaged: this.domains.isTlsManaged() };
  }

  @Get(':id')
  @Permissions('domains:read')
  get(@Param('id') id: string) {
    return this.domains.get(id);
  }

  @Post()
  @Permissions('domains:manage')
  create(@Body() dto: CreateDomainDto) {
    return this.domains.create(dto);
  }

  @Delete(':id')
  @Permissions('domains:manage')
  remove(@Param('id') id: string) {
    return this.domains.remove(id);
  }

  @Get(':id/verification-instructions')
  @Permissions('domains:read')
  verificationInstructions(@Param('id') id: string) {
    return this.domains.getVerificationInstructions(id);
  }

  @Post(':id/verify')
  @Permissions('domains:manage')
  verify(@Param('id') id: string) {
    return this.domains.verify(id);
  }
}
