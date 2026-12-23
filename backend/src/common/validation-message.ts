import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

function lastNumber(raw: string): string {
  const m = raw.match(/(-?\d+(?:\.\d+)?)\s*(?:characters|символов)?$/i);
  return m ? m[1] : raw;
}

function allowedValues(raw: string): string {
  const idx = raw.indexOf(': ');
  return idx >= 0 ? raw.slice(idx + 2) : raw;
}

function translateConstraint(key: string, raw: string, prop: string): string {
  const field = `поле «${prop}»`;
  switch (key) {
    case 'whitelistValidation':
      return `${field} не допускается`;
    case 'isNotEmpty':
      return `${field} не должно быть пустым`;
    case 'isEmail':
      return `${field} должно быть корректным email-адресом`;
    case 'isString':
      return `${field} должно быть строкой`;
    case 'isNumber':
      return `${field} должно быть числом`;
    case 'isInt':
      return `${field} должно быть целым числом`;
    case 'isBoolean':
      return `${field} должно быть логическим значением (true/false)`;
    case 'isUUID':
      return `${field} должно быть корректным UUID`;
    case 'isDateString':
    case 'isDate':
      return `${field} должно быть корректной датой (ISO 8601)`;
    case 'isArray':
      return `${field} должно быть списком (массивом)`;
    case 'min':
      return `${field} должно быть не меньше ${lastNumber(raw)}`;
    case 'max':
      return `${field} должно быть не больше ${lastNumber(raw)}`;
    case 'minLength':
      return `${field} не должно быть короче ${lastNumber(raw)} символов`;
    case 'maxLength':
      return `${field} не должно быть длиннее ${lastNumber(raw)} символов`;
    case 'arrayMinSize':
      return `в поле «${prop}» должно быть не меньше ${lastNumber(raw)} элементов`;
    case 'arrayMaxSize':
      return `в поле «${prop}» должно быть не больше ${lastNumber(raw)} элементов`;
    case 'isIn':
    case 'isEnum':
      return `${field} имеет недопустимое значение (допустимые: ${allowedValues(raw)})`;
    case 'matches':
      return `${field} имеет недопустимый формат`;
    case 'unknownValue':
      return `${field} имеет неверный формат вложенного объекта`;
    default:
      return `Поле «${prop}»: ${raw.replace(/^\S+\s+/, '')}`;
  }
}

export function formatValidationErrors(
  errors: ValidationError[],
  prefix = '',
): string[] {
  const out: string[] = [];
  for (const err of errors) {
    const hasOwnProp =
      typeof err.property === 'string' &&
      err.property.length > 0 &&
      err.property !== 'undefined';
    const prop = hasOwnProp
      ? prefix
        ? `${prefix}.${err.property}`
        : err.property
      : prefix || 'значение';
    if (err.constraints) {
      for (const [key, raw] of Object.entries(err.constraints)) {
        out.push(translateConstraint(key, raw, prop));
      }
    }
    if (err.children?.length) {
      out.push(...formatValidationErrors(err.children, prop));
    }
  }
  return out;
}

export function validationExceptionFactory(
  errors: ValidationError[],
): BadRequestException {
  return new BadRequestException(formatValidationErrors(errors));
}
