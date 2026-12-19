import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ReviewParticipantDto {
  @ApiProperty({ enum: ['UNREVIEWED', 'ACTIVE', 'INACTIVE'] })
  @IsIn(['UNREVIEWED', 'ACTIVE', 'INACTIVE'])
  reviewStatus!: 'UNREVIEWED' | 'ACTIVE' | 'INACTIVE';
}
