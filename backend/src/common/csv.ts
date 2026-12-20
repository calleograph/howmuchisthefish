/**
 * Единое безопасное экранирование ячейки CSV (V12-09, INF-18): защита от
 * формульных инъекций Excel/LibreOffice (ведущие = + - @, таб, CR/LF и
 * ведущие пробелы) + корректное quoting значений с , " и переносами строк.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text =
    typeof value === 'string'
      ? value
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const dangerous = /^\s/.test(text) || /^[=+\-@\t\r\n]/.test(text);
  if (dangerous) text = `'${text}`;
  if (
    dangerous ||
    text.includes(',') ||
    text.includes('"') ||
    text.includes('\n') ||
    text.includes('\r')
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
