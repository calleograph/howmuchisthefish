import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const ROLES = ['ADMIN', 'OPERATOR', 'VIEWER', 'AUDITOR'];

export class CreateUserDto {
  @ApiProperty()
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(200)
  firstName!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(200)
  lastName!: string;

  @ApiProperty({ enum: ROLES })
  @IsIn(ROLES)
  role!: 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'AUDITOR';

  @ApiPropertyOptional({
    description:
      'Если не задан — создаётся одноразовая ссылка установки пароля',
  })
  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  password?: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastName?: string;

  @ApiPropertyOptional({ enum: ROLES })
  @IsOptional()
  @IsIn(ROLES)
  role?: 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'AUDITOR';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
