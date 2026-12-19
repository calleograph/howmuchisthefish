import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import {
  CreateTrainingCourseDto,
  UpdateTrainingCourseDto,
} from './dto/training.dto';

@Injectable()
export class TrainingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  list() {
    return this.prisma.trainingCourse.findMany({
      orderBy: [{ type: 'asc' }, { isDefault: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async get(id: string) {
    const course = await this.prisma.trainingCourse.findUnique({
      where: { id },
    });
    if (!course) throw new NotFoundException('Обучающая страница не найдена');
    return course;
  }

  async create(dto: CreateTrainingCourseDto, actorId: string, ip?: string) {
    if (dto.isDefault) await this.clearDefault(dto.type);
    const course = await this.prisma.trainingCourse.create({
      data: { ...dto, isDefault: dto.isDefault ?? false },
    });
    await this.auth.audit(
      actorId,
      'training.created',
      'TrainingCourse',
      course.id,
      { type: course.type },
      ip,
    );
    return course;
  }

  async update(
    id: string,
    dto: UpdateTrainingCourseDto,
    actorId: string,
    ip?: string,
  ) {
    const current = await this.get(id);
    const nextType = dto.type ?? current.type;
    if (dto.isDefault) await this.clearDefault(nextType, id);
    const course = await this.prisma.trainingCourse.update({
      where: { id },
      data: { ...dto },
    });
    await this.auth.audit(
      actorId,
      'training.updated',
      'TrainingCourse',
      id,
      { ...dto },
      ip,
    );
    return course;
  }

  async remove(id: string, actorId: string, ip?: string) {
    const course = await this.get(id);
    await this.prisma.trainingCourse.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'training.deleted',
      'TrainingCourse',
      id,
      { name: course.name },
      ip,
    );
    return { ok: true };
  }

  private async clearDefault(type: string, exceptId?: string) {
    await this.prisma.trainingCourse.updateMany({
      where: {
        type: type as never,
        isDefault: true,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      data: { isDefault: false },
    });
  }
}
