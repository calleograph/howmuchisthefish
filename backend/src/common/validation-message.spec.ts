import { BadRequestException } from '@nestjs/common';
import { plainToInstance, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { validate } from 'class-validator';
import {
  formatValidationErrors,
  validationExceptionFactory,
} from './validation-message';

class InnerDto {
  @IsEmail()
  email!: string;
}

class SampleDto {
  @IsNotEmpty()
  @MinLength(3)
  name!: string;

  @IsIn(['DRAFT', 'RUNNING'])
  status!: string;

  @IsInt()
  @Min(1)
  count!: number;

  @IsOptional()
  @MaxLength(5)
  code?: string;

  @ValidateNested()
  @Type(() => InnerDto)
  inner!: InnerDto;
}

describe('validationExceptionFactory — русские сообщения ValidationPipe', () => {
  it('переводит основные ограничения, неизвестные поля и вложенные ошибки', async () => {
    const dto = plainToInstance(SampleDto, {
      name: 'a',
      status: 'BAD',
      count: 0,
      unknownField: 'x',
      inner: { email: 'not-an-email' },
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const messages = formatValidationErrors(errors);

    expect(messages).toEqual(
      expect.arrayContaining([
        'поле «name» не должно быть короче 3 символов',
        'поле «status» имеет недопустимое значение (допустимые: DRAFT, RUNNING)',
        'поле «count» должно быть не меньше 1',
        'поле «unknownField» не допускается',
        'поле «inner.email» должно быть корректным email-адресом',
      ]),
    );

    const exc = validationExceptionFactory(errors);
    expect(exc).toBeInstanceOf(BadRequestException);
    expect(exc.getStatus()).toBe(400);
    const body = exc.getResponse() as { message: string[] };
    expect(body.message).toEqual(messages);
    expect(messages.every((m) => !m.startsWith('name '))).toBe(true);
    expect(messages.some((m) => m.includes('undefined'))).toBe(false);
  });

  it('не печатает undefined в пути при ошибке формата вложенного объекта', () => {
    const messages = formatValidationErrors(
      [
        {
          target: {},
          property: 'undefined',
          value: 'x',
          constraints: { unknownValue: 'an unknown value was passed' },
          children: [],
        } as any,
      ],
      'inner',
    );
    expect(messages).toEqual([
      'поле «inner» имеет неверный формат вложенного объекта',
    ]);
  });
});
