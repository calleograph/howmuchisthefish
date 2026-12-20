import { csvCell } from './csv';

describe('csvCell (V12-09, защита от формульных инъекций)', () => {
  it.each([
    '=1+1',
    '+cmd|calc',
    '-2+3',
    '@SUM(A1:A2)',
    '\t=1',
    '\r=1',
    '\n=1',
    ' =1',
    '   =1+1',
    '  leading',
  ])('префиксует %j апострофом и кавычит', (value) => {
    const out = csvCell(value);
    expect(out.startsWith(`"'`)).toBe(true);
    expect(out.endsWith('"')).toBe(true);
  });

  it('экранирует запятые, кавычки и переносы строк', () => {
    expect(csvCell('IT, Support')).toBe('"IT, Support"');
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('простые числа/булевы/строки не ломает', () => {
    expect(csvCell(42)).toBe('42');
    expect(csvCell(true)).toBe('true');
    expect(csvCell('ivan@example.com')).toBe('ivan@example.com');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });
});
