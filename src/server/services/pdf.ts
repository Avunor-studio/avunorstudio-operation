import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import type {
  ClientDTO,
  ContractDTO,
  CurrencyCode,
  DocumentDTO,
  DocumentItemDTO,
  PaymentDTO,
  StudioSettingsDTO,
} from '../../shared/types.js';
import { buildUpiUri, formatPdfCurrency } from './gst.js';
import { encodeQrMatrix } from './qr.js';

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 44;
const MARGIN_TOP = 46;
const MARGIN_BOTTOM = 48;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;

const COLOR_INK = rgb(0.09, 0.09, 0.11); // #18181b
const COLOR_MUTED = rgb(0.44, 0.44, 0.48); // #71717a
const COLOR_SOFT = rgb(0.25, 0.25, 0.27); // #3f3f46
const COLOR_RULE = rgb(0.89, 0.89, 0.91); // #e4e4e7
const COLOR_SURFACE = rgb(0.97, 0.97, 0.98); // #f8f8fa
const COLOR_WHITE = rgb(1, 1, 1);
const COLOR_EMERALD = rgb(0.02, 0.59, 0.41); // #059669
const COLOR_EMERALD_BG = rgb(0.93, 0.99, 0.96);
const COLOR_AMBER = rgb(0.71, 0.33, 0.04);

/**
 * WinAnsi-safe text sanitizer for `pdf-lib` StandardFonts (Helvetica).
 * Replaces characters outside WinAnsi (such as '₹' U+20B9) so rendering never throws.
 */
function sanitizeWinAnsi(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\u20B9/g, 'INR ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/\t/g, '  ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[^\x20-\x7E\xA1-\xFF\n]/g, '');
}

function safeLine(input: string | null | undefined): string {
  return sanitizeWinAnsi(input).replace(/\n+/g, ' ').trim();
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const clean = sanitizeWinAnsi(text);
  const paragraphs = clean.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
        }
        // Handle unusually long single token (URL/hash)
        if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            const next = chunk + ch;
            if (font.widthOfTextAtSize(next, fontSize) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = next;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function drawRightText(
  page: PDFPage,
  text: string,
  rightX: number,
  y: number,
  font: PDFFont,
  size: number,
  color = COLOR_INK,
): void {
  const safe = safeLine(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: rightX - width, y, size, font, color });
}

function formatDateLabel(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return safeLine(dateStr);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function drawVectorQr(
  page: PDFPage,
  matrix: boolean[][],
  x: number,
  yBottom: number,
  boxSize: number,
): void {
  const modules = matrix.length;
  if (modules === 0) return;
  const quietZone = 3;
  const totalModules = modules + quietZone * 2;
  const moduleSize = boxSize / totalModules;

  // Crisp white card with hairline border
  page.drawRectangle({
    x,
    y: yBottom,
    width: boxSize,
    height: boxSize,
    color: COLOR_WHITE,
    borderColor: COLOR_RULE,
    borderWidth: 0.75,
  });

  for (let r = 0; r < modules; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < modules; c++) {
      if (row[c]) {
        const px = x + (c + quietZone) * moduleSize;
        const py = yBottom + boxSize - (r + quietZone + 1) * moduleSize;
        page.drawRectangle({
          x: px,
          y: py,
          width: moduleSize + 0.04, // tiny overlap avoids hairline seams in PDF viewers
          height: moduleSize + 0.04,
          color: COLOR_INK,
        });
      }
    }
  }
}

function applyPageFooters(
  pdfDoc: PDFDocument,
  font: PDFFont,
  leftLabel: string,
): void {
  const pages = pdfDoc.getPages();
  const total = pages.length;
  pages.forEach((page, index) => {
    page.drawLine({
      start: { x: MARGIN_X, y: 34 },
      end: { x: A4_WIDTH - MARGIN_X, y: 34 },
      thickness: 0.5,
      color: COLOR_RULE,
    });
    page.drawText(safeLine(leftLabel), {
      x: MARGIN_X,
      y: 22,
      size: 7.5,
      font,
      color: COLOR_MUTED,
    });
    drawRightText(page, `Page ${index + 1} of ${total}`, A4_WIDTH - MARGIN_X, 22, font, 7.5, COLOR_MUTED);
  });
}

export interface PdfLogoAsset {
  bytes: Uint8Array;
  contentType: string;
}

export async function loadStudioLogo(
  env: Env,
  logoR2Key: string | null | undefined,
): Promise<PdfLogoAsset | null> {
  if (!logoR2Key || !env.STUDIO_FILES) return null;
  try {
    const obj = await env.STUDIO_FILES.get(logoR2Key);
    if (!obj) return null;
    const rawContentType = obj.httpMetadata?.contentType?.toLowerCase();
    let contentType = '';
    if (rawContentType === 'image/png' || rawContentType === 'image/jpeg' || rawContentType === 'image/jpg') {
      contentType = rawContentType === 'image/jpg' ? 'image/jpeg' : rawContentType;
    } else if (/\.jpe?g$/i.test(logoR2Key)) {
      contentType = 'image/jpeg';
    } else if (/\.png$/i.test(logoR2Key)) {
      contentType = 'image/png';
    } else {
      return null;
    }
    const buffer = await obj.arrayBuffer();
    if (buffer.byteLength === 0) return null;
    return {
      bytes: new Uint8Array(buffer),
      contentType,
    };
  } catch {
    return null;
  }
}

async function embedScaledLogo(
  pdfDoc: PDFDocument,
  logo: PdfLogoAsset | null | undefined,
  maxWidth = 120,
  maxHeight = 42,
): Promise<{ image: PDFImage; width: number; height: number } | null> {
  if (!logo || logo.bytes.byteLength === 0) return null;
  try {
    const ct = logo.contentType.toLowerCase();
    const image =
      ct === 'image/png'
        ? await pdfDoc.embedPng(logo.bytes)
        : ct === 'image/jpeg' || ct === 'image/jpg'
          ? await pdfDoc.embedJpg(logo.bytes)
          : null;
    if (!image) return null;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    return {
      image,
      width: image.width * scale,
      height: image.height * scale,
    };
  } catch {
    return null;
  }
}

/**
 * Renders an editorial A4 Tax Invoice or Quotation PDF with optional
 * scannable vector UPI QR code (pure Workers compatible via `pdf-lib`).
 */
export async function renderDocumentPdf(
  doc: DocumentDTO,
  items: DocumentItemDTO[],
  payments: PaymentDTO[],
  studio: StudioSettingsDTO,
  client: ClientDTO,
  logo?: PdfLogoAsset | null,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const embeddedLogo = await embedScaledLogo(pdfDoc, logo, 120, 42);

  const currency: CurrencyCode = doc.currency || 'INR';
  const money = (paise: number) => formatPdfCurrency(paise, currency);

  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - MARGIN_TOP;

  const ensureSpace = (needed: number): void => {
    if (y - needed < MARGIN_BOTTOM + 12) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      y = A4_HEIGHT - MARGIN_TOP;
    }
  };

  // Top Header: Studio Info (left) vs Document Metadata (right)
  const docLabel = doc.type === 'invoice' ? 'TAX INVOICE' : 'QUOTATION';
  const studioTitle = safeLine(studio.studioName || 'Avunor Studio');
  let titleY = y - 4;
  if (embeddedLogo) {
    const logoTop = y + 10;
    page.drawImage(embeddedLogo.image, {
      x: MARGIN_X,
      y: logoTop - embeddedLogo.height,
      width: embeddedLogo.width,
      height: embeddedLogo.height,
    });
    titleY = logoTop - embeddedLogo.height - 19;
  }
  page.drawText(studioTitle, { x: MARGIN_X, y: titleY, size: 19, font: fontBold, color: COLOR_INK });

  drawRightText(page, docLabel, A4_WIDTH - MARGIN_X, y - 2, fontBold, 14, COLOR_INK);
  drawRightText(page, doc.docNumber, A4_WIDTH - MARGIN_X, y - 19, fontRegular, 10.5, COLOR_SOFT);

  let leftY = titleY - 19;
  const studioLines: string[] = [];
  if (studio.legalName && studio.legalName !== studio.studioName) studioLines.push(studio.legalName);
  if (studio.address) studioLines.push(...wrapText(studio.address, fontRegular, 8.5, 250));
  if (studio.gstin) studioLines.push(`GSTIN: ${studio.gstin}`);
  if (studio.pan) studioLines.push(`PAN: ${studio.pan}`);
  const contactLine = [studio.email, studio.phone].filter(Boolean).join('  |  ');
  if (contactLine) studioLines.push(contactLine);

  for (const line of studioLines) {
    page.drawText(safeLine(line), { x: MARGIN_X, y: leftY, size: 8.5, font: fontRegular, color: COLOR_MUTED });
    leftY -= 12;
  }

  let rightY = y - 36;
  const metaRows: Array<[string, string]> = [['Issue Date', formatDateLabel(doc.issueDate)]];
  if (doc.type === 'invoice' && doc.dueDate) metaRows.push(['Due Date', formatDateLabel(doc.dueDate)]);
  if (doc.type === 'quote' && doc.validUntil) metaRows.push(['Valid Until', formatDateLabel(doc.validUntil)]);
  const hasTax = doc.taxTotalPaise > 0 || items.some((item) => item.taxRateBps > 0);
  if (hasTax) {
    metaRows.push(['Supply Type', doc.isInterstate ? 'Inter-State (IGST)' : 'Intra-State (CGST/SGST)']);
  } else if (studio.gstin) {
    metaRows.push(['Supply Type', 'Non-GST / Exempt']);
  }

  for (const [k, v] of metaRows) {
    drawRightText(page, `${k}: ${v}`, A4_WIDTH - MARGIN_X, rightY, fontRegular, 8.5, COLOR_MUTED);
    rightY -= 12.5;
  }

  // PAID stamp badge when settled
  const isPaid =
    doc.status === 'paid' ||
    (doc.type === 'invoice' && doc.totalPaise > 0 && doc.balanceDuePaise <= 0);
  if (isPaid) {
    const badgeW = 72;
    const badgeH = 22;
    const badgeX = A4_WIDTH - MARGIN_X - badgeW;
    const badgeY = rightY - 14;
    page.drawRectangle({
      x: badgeX,
      y: badgeY,
      width: badgeW,
      height: badgeH,
      color: COLOR_EMERALD_BG,
      borderColor: COLOR_EMERALD,
      borderWidth: 1.2,
    });
    const label = 'PAID';
    const lw = fontBold.widthOfTextAtSize(label, 11);
    page.drawText(label, {
      x: badgeX + (badgeW - lw) / 2,
      y: badgeY + 6.5,
      size: 11,
      font: fontBold,
      color: COLOR_EMERALD,
    });
    rightY = badgeY - 8;
  }

  y = Math.min(leftY, rightY) - 10;
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: A4_WIDTH - MARGIN_X, y },
    thickness: 1,
    color: COLOR_INK,
  });
  y -= 20;

  // Bill-To Block
  page.drawText('BILL TO', { x: MARGIN_X, y, size: 7.5, font: fontBold, color: COLOR_MUTED });
  if (doc.title) {
    drawRightText(page, 'SUBJECT', A4_WIDTH - MARGIN_X, y, fontBold, 7.5, COLOR_MUTED);
  }
  y -= 13;

  const clientName = safeLine(client.companyName || client.name);
  page.drawText(clientName, { x: MARGIN_X, y, size: 11, font: fontBold, color: COLOR_INK });
  if (doc.title) {
    drawRightText(page, doc.title, A4_WIDTH - MARGIN_X, y, fontBold, 10, COLOR_INK);
  }
  y -= 13;

  const clientLines: string[] = [];
  if (client.companyName && client.name && client.companyName !== client.name) {
    clientLines.push(`Attn: ${client.name}`);
  }
  if (client.billingAddress) {
    clientLines.push(...wrapText(client.billingAddress, fontRegular, 8.5, 290));
  }
  if (client.gstin) clientLines.push(`GSTIN: ${client.gstin}`);
  if (client.pan) clientLines.push(`PAN: ${client.pan}`);
  if (client.email) clientLines.push(client.email);

  for (const line of clientLines) {
    page.drawText(safeLine(line), { x: MARGIN_X, y, size: 8.5, font: fontRegular, color: COLOR_SOFT });
    y -= 12;
  }

  y -= 14;

  // Itemized Table Header
  const colDescX = MARGIN_X + 8;
  const colDescW = 212;
  const colHsnX = MARGIN_X + 226;
  const colQtyRight = MARGIN_X + 318;
  const colRateRight = MARGIN_X + 394;
  const colTaxRight = MARGIN_X + 434;
  const colAmtRight = A4_WIDTH - MARGIN_X - 8;

  const drawTableHeader = (): void => {
    page.drawRectangle({
      x: MARGIN_X,
      y: y - 16,
      width: CONTENT_WIDTH,
      height: 22,
      color: COLOR_SURFACE,
      borderColor: COLOR_RULE,
      borderWidth: 0.6,
    });
    const ty = y - 9;
    page.drawText('DESCRIPTION', { x: colDescX, y: ty, size: 7.5, font: fontBold, color: COLOR_MUTED });
    page.drawText('SAC/HSN', { x: colHsnX, y: ty, size: 7.5, font: fontBold, color: COLOR_MUTED });
    drawRightText(page, 'QTY', colQtyRight, ty, fontBold, 7.5, COLOR_MUTED);
    drawRightText(page, 'RATE', colRateRight, ty, fontBold, 7.5, COLOR_MUTED);
    drawRightText(page, 'GST', colTaxRight, ty, fontBold, 7.5, COLOR_MUTED);
    drawRightText(page, 'AMOUNT', colAmtRight, ty, fontBold, 7.5, COLOR_MUTED);
    y -= 24;
  };

  drawTableHeader();

  for (const item of items) {
    const descLines = wrapText(item.description, fontRegular, 9, colDescW);
    const rowHeight = Math.max(24, descLines.length * 12 + 10);

    if (y - rowHeight < MARGIN_BOTTOM + 20) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      y = A4_HEIGHT - MARGIN_TOP;
      drawTableHeader();
    }

    const rowTopY = y - 11;
    descLines.forEach((line, idx) => {
      page.drawText(line, {
        x: colDescX,
        y: rowTopY - idx * 12,
        size: 9,
        font: idx === 0 ? fontBold : fontRegular,
        color: idx === 0 ? COLOR_INK : COLOR_SOFT,
      });
    });

    page.drawText(safeLine(item.hsnSac || '-'), { x: colHsnX, y: rowTopY, size: 8.5, font: fontRegular, color: COLOR_MUTED });
    const qtyLabel = `${Number(item.quantity)} ${item.unit || ''}`.trim();
    drawRightText(page, qtyLabel, colQtyRight, rowTopY, fontRegular, 8.5, COLOR_SOFT);
    drawRightText(page, money(item.unitPricePaise), colRateRight, rowTopY, fontRegular, 8.5, COLOR_SOFT);
    const gstPct = (item.taxRateBps / 100).toFixed(item.taxRateBps % 100 === 0 ? 0 : 2);
    drawRightText(page, `${gstPct}%`, colTaxRight, rowTopY, fontRegular, 8.5, COLOR_SOFT);
    drawRightText(page, money(item.lineSubtotalPaise), colAmtRight, rowTopY, fontBold, 8.5, COLOR_INK);

    y -= rowHeight;
    page.drawLine({
      start: { x: MARGIN_X, y },
      end: { x: A4_WIDTH - MARGIN_X, y },
      thickness: 0.4,
      color: COLOR_RULE,
    });
  }

  y -= 16;

  // Totals summary (right-aligned card)
  const summaryRows: Array<{ label: string; value: string; bold?: boolean; accent?: boolean }> = [
    { label: 'Subtotal', value: money(doc.subtotalPaise) },
  ];
  if (doc.discountPaise > 0) {
    summaryRows.push({ label: 'Discount', value: `- ${money(doc.discountPaise)}` });
  }
  if (doc.taxTotalPaise === 0) {
    summaryRows.push({ label: 'Tax (Non-GST)', value: money(0) });
  } else if (doc.isInterstate) {
    summaryRows.push({ label: 'IGST', value: money(doc.igstPaise) });
  } else {
    summaryRows.push({ label: 'CGST', value: money(doc.cgstPaise) });
    summaryRows.push({ label: 'SGST', value: money(doc.sgstPaise) });
  }
  summaryRows.push({ label: 'Total', value: money(doc.totalPaise), bold: true });
  if (doc.amountPaidPaise > 0) {
    summaryRows.push({ label: 'Paid', value: `- ${money(doc.amountPaidPaise)}` });
  }
  if (doc.type === 'invoice') {
    summaryRows.push({
      label: 'Balance Due',
      value: money(doc.balanceDuePaise),
      bold: true,
      accent: true,
    });
  }

  ensureSpace(summaryRows.length * 16 + 18);

  const sumBoxX = A4_WIDTH - MARGIN_X - 220;
  for (const row of summaryRows) {
    if (row.accent) {
      page.drawRectangle({
        x: sumBoxX - 8,
        y: y - 7,
        width: 228,
        height: 21,
        color: doc.balanceDuePaise <= 0 ? COLOR_EMERALD_BG : COLOR_SURFACE,
        borderColor: doc.balanceDuePaise <= 0 ? COLOR_EMERALD : COLOR_INK,
        borderWidth: 0.75,
      });
    } else if (row.bold) {
      page.drawLine({
        start: { x: sumBoxX - 8, y: y + 11 },
        end: { x: A4_WIDTH - MARGIN_X, y: y + 11 },
        thickness: 0.6,
        color: COLOR_RULE,
      });
    }
    const f = row.bold ? fontBold : fontRegular;
    const sz = row.accent ? 10 : row.bold ? 9.5 : 8.5;
    const col = row.accent && doc.balanceDuePaise <= 0 ? COLOR_EMERALD : row.bold ? COLOR_INK : COLOR_SOFT;
    page.drawText(row.label, { x: sumBoxX, y, size: sz, font: f, color: col });
    drawRightText(page, row.value, A4_WIDTH - MARGIN_X - 4, y, f, sz, col);
    y -= row.accent ? 22 : 15;
  }

  // Payment History (if any)
  if (payments.length > 0) {
    y -= 10;
    ensureSpace(34 + payments.length * 13);
    page.drawText('PAYMENTS RECEIVED', { x: MARGIN_X, y, size: 7.5, font: fontBold, color: COLOR_MUTED });
    y -= 12;
    for (const p of payments) {
      const refText = p.reference ? ` (${p.reference})` : '';
      page.drawText(`${formatDateLabel(p.paidAt)} - ${p.method.replace(/_/g, ' ').toUpperCase()}${safeLine(refText)}`, {
        x: MARGIN_X,
        y,
        size: 8,
        font: fontRegular,
        color: COLOR_SOFT,
      });
      drawRightText(page, money(p.amountPaise), MARGIN_X + 280, y, fontBold, 8, COLOR_EMERALD);
      y -= 12;
    }
  }

  // Bottom Bank Details + Vector UPI QR Block
  y -= 18;
  const shouldShowQr =
    Boolean(studio.upiId) &&
    currency === 'INR' &&
    doc.balanceDuePaise > 0 &&
    doc.status !== 'void' &&
    doc.status !== 'rejected';

  const blockHeight = shouldShowQr ? 142 : 95;
  ensureSpace(blockHeight + 10);

  page.drawLine({
    start: { x: MARGIN_X, y: y + 6 },
    end: { x: A4_WIDTH - MARGIN_X, y: y + 6 },
    thickness: 0.5,
    color: COLOR_RULE,
  });

  let bankY = y - 10;
  page.drawText('PAYMENT & BANK DETAILS', { x: MARGIN_X, y: bankY, size: 7.5, font: fontBold, color: COLOR_MUTED });
  bankY -= 13;

  const bankRows: string[] = [];
  if (studio.bankAccountName) bankRows.push(`Account Name: ${studio.bankAccountName}`);
  if (studio.bankName) bankRows.push(`Bank: ${studio.bankName}`);
  if (studio.bankAccountNumber) bankRows.push(`Account No: ${studio.bankAccountNumber}`);
  if (studio.bankIfsc) bankRows.push(`IFSC Code: ${studio.bankIfsc}`);
  if (studio.upiId) bankRows.push(`UPI ID: ${studio.upiId}`);
  if (bankRows.length === 0) bankRows.push('Contact studio for payment instructions.');

  for (const row of bankRows) {
    page.drawText(safeLine(row), { x: MARGIN_X, y: bankY, size: 8.5, font: fontRegular, color: COLOR_SOFT });
    bankY -= 12;
  }

  // Notes & Terms under Bank Details
  const notesWidth = shouldShowQr ? CONTENT_WIDTH - 140 : CONTENT_WIDTH;
  if (doc.notes) {
    bankY -= 6;
    page.drawText('NOTES', { x: MARGIN_X, y: bankY, size: 7.5, font: fontBold, color: COLOR_MUTED });
    bankY -= 11;
    for (const line of wrapText(doc.notes, fontRegular, 8, notesWidth).slice(0, 5)) {
      page.drawText(line, { x: MARGIN_X, y: bankY, size: 8, font: fontRegular, color: COLOR_MUTED });
      bankY -= 10.5;
    }
  }
  if (doc.terms) {
    bankY -= 5;
    page.drawText('TERMS', { x: MARGIN_X, y: bankY, size: 7.5, font: fontBold, color: COLOR_MUTED });
    bankY -= 11;
    for (const line of wrapText(doc.terms, fontRegular, 8, notesWidth).slice(0, 5)) {
      page.drawText(line, { x: MARGIN_X, y: bankY, size: 8, font: fontRegular, color: COLOR_MUTED });
      bankY -= 10.5;
    }
  }

  // Scannable Vector UPI QR Code
  if (shouldShowQr && studio.upiId) {
    const upiUri = buildUpiUri({
      upiId: studio.upiId,
      payeeName: studio.legalName || studio.studioName || 'Avunor Studio',
      amountPaise: doc.balanceDuePaise,
      note: doc.docNumber,
      currency: 'INR',
    });
    const qrMatrix = encodeQrMatrix(upiUri);
    const qrSize = 104;
    const qrX = A4_WIDTH - MARGIN_X - qrSize;
    const qrYBottom = y - 10 - qrSize;

    drawVectorQr(page, qrMatrix, qrX, qrYBottom, qrSize);

    const caption = 'Scan to Pay via UPI';
    const cw = fontBold.widthOfTextAtSize(caption, 7.5);
    page.drawText(caption, {
      x: qrX + (qrSize - cw) / 2,
      y: qrYBottom - 11,
      size: 7.5,
      font: fontBold,
      color: COLOR_INK,
    });
    const amtText = money(doc.balanceDuePaise);
    const aw = fontRegular.widthOfTextAtSize(amtText, 7.5);
    page.drawText(amtText, {
      x: qrX + (qrSize - aw) / 2,
      y: qrYBottom - 21,
      size: 7.5,
      font: fontRegular,
      color: COLOR_MUTED,
    });
  }

  applyPageFooters(pdfDoc, fontRegular, `${studioTitle}  |  ${doc.docNumber}  |  Computer-generated document`);
  return pdfDoc.save();
}

/**
 * Renders an editorial multi-page A4 Contract / Agreement PDF with markdown
 * heading & list rendering and a boxed Digital Signature Certificate when signed.
 */
export async function renderContractPdf(
  contract: ContractDTO,
  studio: StudioSettingsDTO,
  client: ClientDTO,
  logo?: PdfLogoAsset | null,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const embeddedLogo = await embedScaledLogo(pdfDoc, logo, 120, 42);

  const currency: CurrencyCode = contract.currency || 'INR';
  const studioTitle = safeLine(studio.studioName || 'Avunor Studio');

  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - MARGIN_TOP;

  const ensureSpace = (needed: number): void => {
    if (y - needed < MARGIN_BOTTOM + 10) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      y = A4_HEIGHT - MARGIN_TOP;
    }
  };

  // Header
  let contractTitleY = y - 4;
  if (embeddedLogo) {
    const logoTop = y + 10;
    page.drawImage(embeddedLogo.image, {
      x: MARGIN_X,
      y: logoTop - embeddedLogo.height,
      width: embeddedLogo.width,
      height: embeddedLogo.height,
    });
    contractTitleY = logoTop - embeddedLogo.height - 17;
  }
  page.drawText(studioTitle, { x: MARGIN_X, y: contractTitleY, size: 17, font: fontBold, color: COLOR_INK });
  drawRightText(page, 'SERVICE AGREEMENT', A4_WIDTH - MARGIN_X, y - 2, fontBold, 11, COLOR_MUTED);
  drawRightText(page, contract.contractNumber, A4_WIDTH - MARGIN_X, y - 17, fontRegular, 9.5, COLOR_SOFT);
  y = Math.min(contractTitleY - 12, y - 28);

  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: A4_WIDTH - MARGIN_X, y },
    thickness: 1,
    color: COLOR_INK,
  });
  y -= 24;

  // Title
  for (const line of wrapText(contract.title, fontBold, 15, CONTENT_WIDTH)) {
    page.drawText(line, { x: MARGIN_X, y, size: 15, font: fontBold, color: COLOR_INK });
    y -= 20;
  }
  y -= 4;

  // Metadata Box (Parties + Dates + Value)
  const boxH = 74;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - boxH,
    width: CONTENT_WIDTH,
    height: boxH,
    color: COLOR_SURFACE,
    borderColor: COLOR_RULE,
    borderWidth: 0.75,
  });

  page.drawText('SERVICE PROVIDER', { x: MARGIN_X + 12, y: y - 15, size: 7, font: fontBold, color: COLOR_MUTED });
  page.drawText(safeLine(studio.legalName || studio.studioName), { x: MARGIN_X + 12, y: y - 28, size: 9.5, font: fontBold, color: COLOR_INK });
  if (studio.gstin) {
    page.drawText(`GSTIN: ${safeLine(studio.gstin)}`, { x: MARGIN_X + 12, y: y - 41, size: 8, font: fontRegular, color: COLOR_SOFT });
  }
  if (studio.email) {
    page.drawText(safeLine(studio.email), { x: MARGIN_X + 12, y: y - 53, size: 8, font: fontRegular, color: COLOR_MUTED });
  }

  const midX = MARGIN_X + CONTENT_WIDTH / 2 + 12;
  page.drawText('CLIENT', { x: midX, y: y - 15, size: 7, font: fontBold, color: COLOR_MUTED });
  page.drawText(safeLine(client.companyName || client.name), { x: midX, y: y - 28, size: 9.5, font: fontBold, color: COLOR_INK });
  if (client.gstin) {
    page.drawText(`GSTIN: ${safeLine(client.gstin)}`, { x: midX, y: y - 41, size: 8, font: fontRegular, color: COLOR_SOFT });
  }
  const metaParts: string[] = [];
  if (contract.effectiveDate) metaParts.push(`Effective: ${formatDateLabel(contract.effectiveDate)}`);
  if (contract.valuePaise !== null) metaParts.push(`Value: ${formatPdfCurrency(contract.valuePaise, currency)}`);
  if (metaParts.length > 0) {
    page.drawText(metaParts.join('  |  '), { x: midX, y: y - 53, size: 8, font: fontRegular, color: COLOR_MUTED });
  }

  y -= boxH + 22;

  // Markdown body rendering
  const stripInlineMarkdown = (line: string): string =>
    line
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1');

  const rawLines = sanitizeWinAnsi(contract.bodyMarkdown).split('\n');
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      y -= 8;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      ensureSpace(14);
      page.drawLine({
        start: { x: MARGIN_X, y: y + 2 },
        end: { x: A4_WIDTH - MARGIN_X, y: y + 2 },
        thickness: 0.5,
        color: COLOR_RULE,
      });
      y -= 12;
      continue;
    }

    if (trimmed.startsWith('### ')) {
      const heading = stripInlineMarkdown(trimmed.slice(4));
      const lines = wrapText(heading, fontBold, 10.5, CONTENT_WIDTH);
      ensureSpace(lines.length * 14 + 8);
      y -= 4;
      for (const l of lines) {
        page.drawText(l, { x: MARGIN_X, y, size: 10.5, font: fontBold, color: COLOR_INK });
        y -= 14;
      }
      continue;
    }

    if (trimmed.startsWith('## ')) {
      const heading = stripInlineMarkdown(trimmed.slice(3));
      const lines = wrapText(heading, fontBold, 12, CONTENT_WIDTH);
      ensureSpace(lines.length * 16 + 12);
      y -= 8;
      for (const l of lines) {
        page.drawText(l, { x: MARGIN_X, y, size: 12, font: fontBold, color: COLOR_INK });
        y -= 16;
      }
      continue;
    }

    if (trimmed.startsWith('# ')) {
      const heading = stripInlineMarkdown(trimmed.slice(2));
      const lines = wrapText(heading, fontBold, 14, CONTENT_WIDTH);
      ensureSpace(lines.length * 18 + 14);
      y -= 10;
      for (const l of lines) {
        page.drawText(l, { x: MARGIN_X, y, size: 14, font: fontBold, color: COLOR_INK });
        y -= 18;
      }
      continue;
    }

    const bulletMatch = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bulletMatch?.[1]) {
      const itemText = stripInlineMarkdown(bulletMatch[1]);
      const lines = wrapText(itemText, fontRegular, 9.5, CONTENT_WIDTH - 16);
      ensureSpace(lines.length * 13.5 + 4);
      page.drawText('-', { x: MARGIN_X + 4, y, size: 9.5, font: fontBold, color: COLOR_SOFT });
      for (const l of lines) {
        page.drawText(l, { x: MARGIN_X + 14, y, size: 9.5, font: fontRegular, color: COLOR_SOFT });
        y -= 13.5;
      }
      continue;
    }

    const paraText = stripInlineMarkdown(trimmed);
    const lines = wrapText(paraText, fontRegular, 9.5, CONTENT_WIDTH);
    ensureSpace(lines.length * 13.5 + 4);
    for (const l of lines) {
      page.drawText(l, { x: MARGIN_X, y, size: 9.5, font: fontRegular, color: COLOR_SOFT });
      y -= 13.5;
    }
  }

  // Digital Signature & Acceptance Certificate
  y -= 24;
  ensureSpace(120);

  if (contract.signedAt && contract.signedByName) {
    const certH = 104;
    page.drawRectangle({
      x: MARGIN_X,
      y: y - certH,
      width: CONTENT_WIDTH,
      height: certH,
      color: COLOR_EMERALD_BG,
      borderColor: COLOR_EMERALD,
      borderWidth: 1,
    });

    page.drawText('DIGITAL SIGNATURE & ACCEPTANCE CERTIFICATE', {
      x: MARGIN_X + 14,
      y: y - 18,
      size: 8.5,
      font: fontBold,
      color: COLOR_EMERALD,
    });
    page.drawLine({
      start: { x: MARGIN_X + 14, y: y - 26 },
      end: { x: A4_WIDTH - MARGIN_X - 14, y: y - 26 },
      thickness: 0.5,
      color: COLOR_EMERALD,
    });

    const signedIso = new Date(contract.signedAt).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    page.drawText(`Signed By: ${safeLine(contract.signedByName)}`, {
      x: MARGIN_X + 14,
      y: y - 42,
      size: 9.5,
      font: fontBold,
      color: COLOR_INK,
    });
    page.drawText(`Email: ${safeLine(contract.signedByEmail || '-')}`, {
      x: MARGIN_X + 14,
      y: y - 57,
      size: 9,
      font: fontRegular,
      color: COLOR_SOFT,
    });
    page.drawText(`Timestamp: ${signedIso}`, {
      x: MARGIN_X + 14,
      y: y - 72,
      size: 9,
      font: fontRegular,
      color: COLOR_SOFT,
    });
    page.drawText(`Signer IP Address: ${safeLine(contract.signatureIp || 'unavailable')}`, {
      x: MARGIN_X + 14,
      y: y - 87,
      size: 9,
      font: fontRegular,
      color: COLOR_SOFT,
    });
  } else {
    const sigBoxH = 82;
    page.drawRectangle({
      x: MARGIN_X,
      y: y - sigBoxH,
      width: CONTENT_WIDTH,
      height: sigBoxH,
      color: COLOR_SURFACE,
      borderColor: COLOR_RULE,
      borderWidth: 0.75,
    });

    page.drawText('SIGNATURES (PENDING ACCEPTANCE)', {
      x: MARGIN_X + 14,
      y: y - 16,
      size: 7.5,
      font: fontBold,
      color: COLOR_AMBER,
    });

    const leftLineEnd = MARGIN_X + 210;
    const rightLineStart = MARGIN_X + CONTENT_WIDTH - 210;
    page.drawLine({
      start: { x: MARGIN_X + 14, y: y - 54 },
      end: { x: leftLineEnd, y: y - 54 },
      thickness: 0.6,
      color: COLOR_INK,
    });
    page.drawText(`For ${studioTitle}`, { x: MARGIN_X + 14, y: y - 68, size: 8, font: fontRegular, color: COLOR_MUTED });

    page.drawLine({
      start: { x: rightLineStart, y: y - 54 },
      end: { x: A4_WIDTH - MARGIN_X - 14, y: y - 54 },
      thickness: 0.6,
      color: COLOR_INK,
    });
    page.drawText(`For ${safeLine(client.companyName || client.name)}`, {
      x: rightLineStart,
      y: y - 68,
      size: 8,
      font: fontRegular,
      color: COLOR_MUTED,
    });
  }

  applyPageFooters(pdfDoc, fontRegular, `${studioTitle}  |  ${contract.contractNumber}  |  Confidential Agreement`);
  return pdfDoc.save();
}
