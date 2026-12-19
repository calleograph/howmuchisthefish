import { BadRequestException } from '@nestjs/common';
import { randomInt } from 'crypto';

export const PASSWORD_MIN_LENGTH = 10;

/** Политика пароля (ADR-0002): длина ≥10, не состоит из одного повторяющегося символа. */
export function assertPasswordPolicy(password: string, label = 'Пароль') {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw new BadRequestException(
      `${label}: минимум ${PASSWORD_MIN_LENGTH} символов`,
    );
  }
  if (password.length > 200) {
    throw new BadRequestException(`${label}: слишком длинный`);
  }
  if (new Set(password).size < 4) {
    throw new BadRequestException(`${label}: слишком простой`);
  }
}

export function generateTemporaryPassword(length = 16): string {
  // Алфавит без неоднозначных символов (0/O, 1/l/I).
  const alphabet =
    'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%^*-_';
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[randomInt(alphabet.length)];
  return out;
}
