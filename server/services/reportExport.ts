import type { Brand, DailyMetricPoint, ReportArchiveItem } from '../types.js';

function escapePdfText(input: string): string {
  // PDF Type1 Helvetica uses WinAnsi/ASCII; strip control chars and escape parens/backslash
  const ascii = input
    .replace(/\u2014/g, '-')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  return ascii.slice(0, 120);
}

export function buildReportPdfBytes(params: {
  report: ReportArchiveItem;
  brand?: Brand;
  recentSeries?: DailyMetricPoint[];
}): Uint8Array {
  const { report, brand } = params;
  const headerBrand =
    brand?.whiteLabel.enabled && brand.whiteLabel.logoText
      ? brand.whiteLabel.logoText
      : 'BeeloftMetric Analytics';
  const footerNote =
    brand?.whiteLabel.enabled && brand.whiteLabel.footerNote
      ? brand.whiteLabel.footerNote
      : 'Generated live on beeloftmetric.biz.id';

  const lines: string[] = [];

  // Warm paper top banner (#fbe1d1 -> 0.984 0.882 0.820)
  lines.push('0.984 0.882 0.820 rg');
  lines.push('48 696 516 56 re f');

  // Sienna header text (#541d0c -> 0.329 0.114 0.047)
  lines.push('0.329 0.114 0.047 rg');
  lines.push('BT /F2 18 Tf 64 724 Td (' + escapePdfText(headerBrand) + ') Tj ET');
  lines.push('BT /F1 10 Tf 64 708 Td (' + escapePdfText(`Format: ${report.format}  |  Window: ${report.dateFrom} to ${report.dateTo}`) + ') Tj ET');

  // Ink black report title
  lines.push('0.094 0.086 0.082 rg');
  lines.push('BT /F2 15 Tf 48 664 Td (' + escapePdfText(report.title) + ') Tj ET');

  lines.push('0.353 0.333 0.314 rg');
  lines.push('BT /F1 10 Tf 48 646 Td (' + escapePdfText(`Brand: ${brand?.name || 'Workspace'}  |  Generated: ${report.createdAt.slice(0, 19).replace('T', ' ')} UTC`) + ') Tj ET');

  // Divider line
  lines.push('0.898 0.875 0.839 RG 1 w');
  lines.push('48 634 m 564 634 l S');

  // Executive KPI Table Box
  lines.push('0.953 0.933 0.906 rg');
  lines.push('48 524 516 96 re f');
  lines.push('0.094 0.086 0.082 rg');
  lines.push('BT /F2 12 Tf 64 598 Td (Executive Performance Summary) Tj ET');

  const kpis: Array<[string, string]> = [
    ['Total Impressions', report.summaryMetrics.impressions.toLocaleString('en-US')],
    ['Total Reach', report.summaryMetrics.reach.toLocaleString('en-US')],
    ['Audience Net Change', `${report.summaryMetrics.followersDelta >= 0 ? '+' : ''}${report.summaryMetrics.followersDelta.toLocaleString('en-US')}`],
    ['Published Posts', report.summaryMetrics.postsPublished.toLocaleString('en-US')]
  ];

  kpis.forEach(([label, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = col === 0 ? 64 : 320;
    const y = row === 0 ? 572 : 538;
    lines.push('0.353 0.333 0.314 rg');
    lines.push(`BT /F1 10 Tf ${x} ${y + 12} Td (${escapePdfText(label)}) Tj ET`);
    lines.push('0.094 0.086 0.082 rg');
    lines.push(`BT /F2 13 Tf ${x} ${y - 4} Td (${escapePdfText(val)}) Tj ET`);
  });

  // Daily trend section
  const series = (params.recentSeries ?? []).slice(-12);
  lines.push('0.094 0.086 0.082 rg');
  lines.push('BT /F2 12 Tf 48 492 Td (Recent Daily Telemetry Breakdown) Tj ET');
  lines.push('0.898 0.875 0.839 RG 0.8 w');
  lines.push('48 484 m 564 484 l S');

  if (series.length === 0) {
    lines.push('0.353 0.333 0.314 rg');
    lines.push('BT /F1 10 Tf 48 464 Td (No daily telemetry snapshots recorded in this period yet.) Tj ET');
  } else {
    lines.push('0.353 0.333 0.314 rg');
    lines.push('BT /F2 9 Tf 48 468 Td (Date) Tj 120 0 Td (Impressions) Tj 110 0 Td (Reach) Tj 100 0 Td (Followers) Tj 100 0 Td (Clicks) Tj ET');
    let y = 450;
    for (const pt of series) {
      lines.push('0.094 0.086 0.082 rg');
      lines.push(
        `BT /F1 9 Tf 48 ${y} Td (${escapePdfText(pt.date)}) Tj 120 0 Td (${escapePdfText(String(pt.impressions))}) Tj 110 0 Td (${escapePdfText(String(pt.reach))}) Tj 100 0 Td (${escapePdfText(String(pt.followers))}) Tj 100 0 Td (${escapePdfText(String(pt.clicks))}) Tj ET`
      );
      y -= 18;
    }
  }

  // Footer
  lines.push('0.898 0.875 0.839 RG 0.8 w');
  lines.push('48 68 m 564 68 l S');
  lines.push('0.353 0.333 0.314 rg');
  lines.push('BT /F1 9 Tf 48 50 Td (' + escapePdfText(footerNote) + ') Tj ET');
  lines.push('BT /F1 9 Tf 460 50 Td (' + escapePdfText(`Report ID: ${report.id}`) + ') Tj ET');

  const streamContent = lines.join('\n') + '\n';
  const enc = new TextEncoder();
  const streamByteLen = enc.encode(streamContent).byteLength;

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamContent}endstream\nendobj\n`
  ];

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let byteOffset = enc.encode(chunks[0]).byteLength;

  for (const obj of objects) {
    offsets.push(byteOffset);
    chunks.push(obj);
    byteOffset += enc.encode(obj).byteLength;
  }

  const xrefOffset = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return enc.encode(chunks.join(''));
}

function escapeCsvCell(val: string | number): string {
  const s = String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildMetricsCsv(params: {
  brandName: string;
  network: string;
  series: DailyMetricPoint[];
}): string {
  const rows = [
    ['date', 'brand', 'channel', 'impressions', 'reach', 'followers', 'interactions', 'clicks'].join(',')
  ];
  for (const pt of params.series) {
    rows.push(
      [
        escapeCsvCell(pt.date),
        escapeCsvCell(params.brandName),
        escapeCsvCell(params.network),
        pt.impressions,
        pt.reach,
        pt.followers,
        pt.interactions,
        pt.clicks
      ].join(',')
    );
  }
  return rows.join('\r\n') + '\r\n';
}
