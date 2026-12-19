import * as ExcelJS from 'exceljs';
import { existsSync } from 'fs';
import { join } from 'path';
import type { ReportTable } from './report-data.service';

export function serializeCsv(table: ReportTable): string {
  const header = table.headers.join(',') + '\n';
  const rows = table.rows.map((row) => row.map(csvEscape).join(',')).join('\n');
  return header + rows;
}

function csvEscape(value: string | number | boolean): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function serializeXlsx(table: ReportTable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Отчёт');
  sheet.addRow(table.headers);
  sheet.getRow(1).font = { bold: true };
  for (const row of table.rows) sheet.addRow(row);
  // Автоширина по самому длинному значению в колонке — без этого XLSX
  // открывается со сжатыми до "###" колонками, читать нечитаемо.
  sheet.columns.forEach((column) => {
    let maxLength = 10;
    column.eachCell?.({ includeEmpty: true }, (cell) => {
      maxLength = Math.max(maxLength, String(cell.value ?? '').length + 2);
    });
    column.width = Math.min(maxLength, 60);
  });
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

const PDF_ROW_LIMIT = 500;

function fontPath(file: string): string | null {
  const candidates = [
    join(__dirname, '..', '..', '..', 'assets', 'fonts', file),
    join('/usr/share/fonts/truetype/dejavu', file),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * PDF-отчёт (ADR-0008): таблица в альбомной A4, шрифт DejaVu Sans (кириллица).
 * Ограничение 500 строк — полный набор доступен в CSV/XLSX.
 */
export async function serializePdf(
  table: ReportTable,
  title = 'Отчёт HowMuchIsTheFish',
): Promise<Buffer> {
  // Ленивая загрузка: pdfkit/fontkit — ESM-зависимость, которую ts-jest не транспилирует
  // при импорте модуля; в рантайме Node 22+ require(esm) работает.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const PDFDocument = require('pdfkit') as typeof import('pdfkit');
  const regular = fontPath('DejaVuSans.ttf');
  const bold = fontPath('DejaVuSans-Bold.ttf');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 30,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (regular) doc.registerFont('body', regular);
    if (bold) doc.registerFont('bold', bold);
    const bodyFont = regular ? 'body' : 'Helvetica';
    const boldFont = bold ? 'bold' : 'Helvetica-Bold';

    const pageWidth =
      doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;
    const rows = table.rows.slice(0, PDF_ROW_LIMIT);
    const allRows = [
      table.headers.map(String),
      ...rows.map((r) => r.map((c) => String(c ?? ''))),
    ];
    const colCount = Math.max(1, table.headers.length);
    const weights = Array.from({ length: colCount }, (_, i) => {
      let max = String(table.headers[i] ?? '').length;
      for (const row of rows) max = Math.max(max, String(row[i] ?? '').length);
      return Math.min(Math.max(max, 6), 60);
    });
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / totalWeight) * pageWidth);
    const fontSize = colCount > 9 ? 6.5 : colCount > 6 ? 7.5 : 8.5;
    const rowHeight = fontSize + 7;

    doc
      .font(boldFont)
      .fontSize(16)
      .fillColor('#111827')
      .text(title, left, doc.page.margins.top, { width: pageWidth });
    doc.moveDown(0.3);
    doc
      .font(bodyFont)
      .fontSize(8)
      .fillColor('#6b7280')
      .text(
        `Сформирован: ${new Date().toISOString()} · строк: ${table.rows.length}${table.rows.length > PDF_ROW_LIMIT ? ` (показаны первые ${PDF_ROW_LIMIT}; полный набор — в CSV/XLSX)` : ''}`,
        { width: pageWidth },
      );
    doc.moveDown(0.5);

    const bottom = () => doc.page.height - doc.page.margins.bottom - 14;
    const drawHeader = () => {
      let x = left;
      const y = doc.y;
      doc.rect(left, y - 2, pageWidth, rowHeight).fill('#f3f4f6');
      doc.font(boldFont).fontSize(fontSize).fillColor('#111827');
      for (let c = 0; c < colCount; c++) {
        doc.text(allRows[0][c] ?? '', x + 2, y + 1, {
          width: widths[c] - 4,
          height: rowHeight,
          ellipsis: true,
          lineBreak: false,
        });
        x += widths[c];
      }
      doc.y = y + rowHeight + 1;
    };

    drawHeader();
    for (let r = 1; r < allRows.length; r++) {
      if (doc.y + rowHeight > bottom()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
        drawHeader();
      }
      let x = left;
      const y = doc.y;
      doc.font(bodyFont).fontSize(fontSize).fillColor('#111827');
      for (let c = 0; c < colCount; c++) {
        doc.text(allRows[r][c] ?? '', x + 2, y + 1, {
          width: widths[c] - 4,
          height: rowHeight,
          ellipsis: true,
          lineBreak: false,
        });
        x += widths[c];
      }
      doc.y = y + rowHeight;
      if (y > bottom()) break;
    }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc
        .font(bodyFont)
        .fontSize(8)
        .fillColor('#6b7280')
        .text(
          `HowMuchIsTheFish · стр. ${i + 1} из ${range.count}`,
          left,
          doc.page.height - doc.page.margins.bottom + 4,
          {
            width: pageWidth,
            align: 'right',
            lineBreak: false,
          },
        );
    }
    doc.end();
  });
}
