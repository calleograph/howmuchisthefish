import {
  base32Decode,
  base32Encode,
  buildOtpauthUrl,
  generateTotp,
  verifyTotp,
} from './totp';
import {
  hasPermission,
  permissionsForRole,
  isKnownPermission,
} from './permissions';
import { assertPasswordPolicy } from './password-policy';

describe('TOTP (RFC 6238)', () => {
  // Тестовый вектор RFC 6238 / RFC 4226: base32-секрет из 20 ASCII-байт
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

  it('base32 encode/decode обратимы', () => {
    expect(base32Decode(base32Encode(Buffer.from('hello'))).toString()).toBe(
      'hello',
    );
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('совпадает с тестовыми векторами RFC 6238 (SHA-1, 8 цифр → последние 6)', () => {
    // RFC 6238 Appendix B (TOTP SHA1): 59 → 94287082; 1111111109 → 07081804; 1234567890 → 89005924
    expect(generateTotp(secret, 0, 30, 8, 59 * 1000)).toBe('94287082');
    expect(generateTotp(secret, 0, 30, 8, 1111111109 * 1000)).toBe('07081804');
    expect(generateTotp(secret, 0, 30, 8, 1234567890 * 1000)).toBe('89005924');
  });

  it('verifyTotp принимает текущий и соседний шаг, отклоняет мусор и далёкий шаг', () => {
    const now = 1_700_000_000_000;
    const code = generateTotp(secret, 0, 30, 6, now);
    expect(verifyTotp(secret, code, { now })).toBe(true);
    expect(
      verifyTotp(secret, generateTotp(secret, -1, 30, 6, now), { now }),
    ).toBe(true);
    expect(
      verifyTotp(secret, generateTotp(secret, 1, 30, 6, now), { now }),
    ).toBe(true);
    expect(
      verifyTotp(secret, generateTotp(secret, 2, 30, 6, now), { now }),
    ).toBe(false);
    expect(verifyTotp(secret, 'abcdef', { now })).toBe(false);
    expect(verifyTotp(secret, '00000', { now })).toBe(false);
  });

  it('строит корректный otpauth URL', () => {
    const url = buildOtpauthUrl('ABC', 'user@example.org');
    expect(url).toContain(
      'otpauth://totp/HowMuchIsTheFish%3Auser%40example.org?secret=ABC',
    );
  });
});

describe('RBAC матрица', () => {
  it('ADMIN имеет все права, VIEWER — только чтение и экспорт', () => {
    const admin = { permissions: permissionsForRole('ADMIN') };
    const viewer = { permissions: permissionsForRole('VIEWER') };
    const operator = { permissions: permissionsForRole('OPERATOR') };
    const auditor = { permissions: permissionsForRole('AUDITOR') };
    expect(hasPermission(admin, 'secrets:reveal')).toBe(true);
    expect(hasPermission(admin, 'settings:manage')).toBe(true);
    expect(hasPermission(viewer, 'campaigns:read')).toBe(true);
    expect(hasPermission(viewer, 'campaigns:manage')).toBe(false);
    expect(hasPermission(viewer, 'secrets:reveal')).toBe(false);
    expect(hasPermission(viewer, 'audit:read')).toBe(false);
    expect(hasPermission(operator, 'campaigns:manage')).toBe(true);
    expect(hasPermission(operator, 'employees:manage')).toBe(true);
    expect(hasPermission(operator, 'users:manage')).toBe(false);
    expect(hasPermission(operator, 'secrets:reveal')).toBe(false);
    expect(hasPermission(operator, 'audit:read')).toBe(false);
    expect(hasPermission(auditor, 'audit:read')).toBe(true);
    expect(hasPermission(auditor, 'campaigns:manage')).toBe(false);
    expect(hasPermission(auditor, 'users:manage')).toBe(false);
  });

  it('неизвестная роль не получает прав', () => {
    expect(permissionsForRole('EDITOR')).toEqual([]);
    expect(isKnownPermission('campaigns:manage')).toBe(true);
    expect(isKnownPermission('anything:else')).toBe(false);
  });
});

describe('Политика пароля', () => {
  it('отклоняет короткие и простые пароли, принимает нормальный', () => {
    expect(() => assertPasswordPolicy('short')).toThrow();
    expect(() => assertPasswordPolicy('aaaaaaaaaaaa')).toThrow();
    expect(() => assertPasswordPolicy('CorrectHorse42!')).not.toThrow();
  });
});
