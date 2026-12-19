import * as ExcelJS from 'exceljs';
import { existsSync } from 'fs';
import { join } from 'path';
import type { ReportChart, ReportTable } from './report-data.service';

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

    if (table.charts?.length) {
      drawPdfCharts(doc, table.charts, left, pageWidth, {
        bodyFont,
        boldFont,
      });
      doc.moveDown(0.6);
    }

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

const CHART_COLORS = [
  '#2563eb',
  '#0f766e',
  '#d97706',
  '#dc2626',
  '#7c3aed',
  '#64748b',
  '#0891b2',
  '#65a30d',
];

/**
 * Векторные диаграммы в PDF (ADR-0013): горизонтальные столбцы и круговая
 * диаграмма через PDFKit, без внешних картинок/шрифтов и без сети.
 */
function drawPdfCharts(
  doc: any,
  charts: ReportChart[],
  left: number,
  pageWidth: number,
  fonts: { bodyFont: string; boldFont: string },
): void {
  const shown = charts.slice(0, 2);
  const gap = 16;
  const boxWidth = (pageWidth - gap * (shown.length - 1)) / shown.length;
  const boxHeight = 150;
  const startY = doc.y;
  shown.forEach((chart, idx) => {
    const x = left + idx * (boxWidth + gap);
    const y = startY;
    doc
      .font(fonts.boldFont)
      .fontSize(9.5)
      .fillColor('#111827')
      .text(chart.title, x, y, {
        width: boxWidth,
        height: 14,
        ellipsis: true,
        lineBreak: false,
      });
    const items = chart.items.slice(0, 8);
    const maxValue = Math.max(1, ...items.map((i) => i.value));
    if (chart.type === 'pie') {
      const total = items.reduce((sum, i) => sum + i.value, 0);
      const cx = x + 56;
      const cy = y + 78;
      const radius = 46;
      if (total <= 0) {
        doc.circle(cx, cy, radius).fill('#e5e7eb');
      } else {
        let angle = -Math.PI / 2;
        items.forEach((item, i) => {
          const delta = (item.value / total) * Math.PI * 2;
          if (item.value <= 0) return;
          doc
            .moveTo(cx, cy)
            .arc(cx, cy, radius, angle, angle + delta)
            .lineTo(cx, cy)
            .closePath()
            .fill(CHART_COLORS[i % CHART_COLORS.length]);
          angle += delta;
        });
      }
      doc.circle(cx, cy, radius * 0.52).fill('#ffffff');
      doc
        .font(fonts.boldFont)
        .fontSize(12)
        .fillColor('#111827')
        .text(String(total), cx - 30, cy - 8, {
          width: 60,
          align: 'center',
          lineBreak: false,
        });
      // Легенда справа от круга
      let ly = y + 24;
      items.forEach((item, i) => {
        doc
          .rect(x + 120, ly + 2, 7, 7)
          .fill(CHART_COLORS[i % CHART_COLORS.length]);
        doc
          .font(fonts.bodyFont)
          .fontSize(7.5)
          .fillColor('#374151')
          .text(`${item.label}: ${item.value}`, x + 131, ly, {
            width: Math.max(20, boxWidth - 132),
            height: 10,
            ellipsis: true,
            lineBreak: false,
          });
        ly += 13;
      });
    } else {
      let ly = y + 24;
      const barX = x + 96;
      const barMaxWidth = Math.max(30, boxWidth - 136);
      items.forEach((item, i) => {
        doc
          .font(fonts.bodyFont)
          .fontSize(7.5)
          .fillColor('#374151')
          .text(item.label, x, ly + 2, {
            width: 92,
            height: 10,
            ellipsis: true,
            lineBreak: false,
          });
        const barW = Math.max(1, (item.value / maxValue) * barMaxWidth);
        doc.rect(barX, ly + 1, barMaxWidth, 10).fill('#f3f4f6');
        doc
          .rect(barX, ly + 1, barW, 10)
          .fill(CHART_COLORS[i % CHART_COLORS.length]);
        doc
          .font(fonts.boldFont)
          .fontSize(7.5)
          .fillColor('#111827')
          .text(String(item.value), barX + barMaxWidth + 4, ly + 2, {
            width: 28,
            height: 10,
            lineBreak: false,
          });
        ly += 15;
      });
    }
  });
  doc.x = left;
  doc.y = startY + boxHeight;
  void doc;
}
