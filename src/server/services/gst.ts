import { sql } from 'drizzle-orm';
import type { CurrencyCode } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { documentSequences } from '../db/schema.js';

const CURRENCY_LOCALE_MAP: Record<CurrencyCode, string> = {
  INR: 'en-IN',
  USD: 'en-US',
  EUR: 'de-DE',
  GBP: 'en-GB',
};

/**
 * Formats integer minor units (paise/cents) as a localized currency string.
 * Examples:
 * - formatINR(12500000, 'INR') -> '₹1,25,000.00'
 * - formatINR(50000, 'USD')    -> '$500.00'
 */
export function formatINR(paise: number, currency: CurrencyCode = 'INR'): string {
  const safePaise = Number.isFinite(paise) ? Math.round(paise) : 0;
  const amount = safePaise / 100;
  const locale = CURRENCY_LOCALE_MAP[currency] ?? 'en-IN';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Formats integer minor units for WinAnsi-safe PDF rendering (no Unicode '₹').
 * Examples:
 * - formatPdfCurrency(12500000, 'INR') -> 'INR 1,25,000.00'
 * - formatPdfCurrency(50000, 'USD')    -> 'USD 500.00'
 */
export function formatPdfCurrency(paise: number, currency: CurrencyCode = 'INR'): string {
  const safePaise = Number.isFinite(paise) ? Math.round(paise) : 0;
  const absAmount = Math.abs(safePaise) / 100;
  const locale = CURRENCY_LOCALE_MAP[currency] ?? 'en-IN';
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(absAmount);
  const sign = safePaise < 0 ? '-' : '';
  return `${sign}${currency} ${formatted}`;
}

/**
 * Returns the Indian Fiscal Year (April 1 – March 31) in 'YYYY-YY' format.
 * Uses UTC date components so Worker timezone behavior is deterministic.
 * Examples:
 * - 2026-12-29 -> '2026-27'
 * - 2027-02-15 -> '2026-27'
 * - 2026-03-31 -> '2025-26'
 * - 2026-04-01 -> '2026-27'
 */
export function getIndianFiscalYear(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1; // 1–12
  const startYear = month >= 4 ? year : year - 1;
  const endYearShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endYearShort}`;
}

export interface DocumentLineInput {
  description: string;
  hsnSac?: string | null;
  quantity: number;
  unit?: string;
  unitPricePaise: number;
  taxRateBps: number;
}

export interface CalculatedLineItem {
  description: string;
  hsnSac: string | null;
  quantity: number;
  unit: string;
  unitPricePaise: number;
  taxRateBps: number;
  lineSubtotalPaise: number;
  lineTaxPaise: number;
  lineTotalPaise: number;
  sortOrder: number;
}

export interface CalculateDocumentTotalsInput {
  items: DocumentLineInput[];
  discountPaise?: number;
  isInterstate: boolean;
}

export interface CalculateDocumentTotalsResult {
  items: CalculatedLineItem[];
  subtotalPaise: number;
  discountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxTotalPaise: number;
  totalPaise: number;
}

/**
 * Pure integer-paise GST calculator.
 * - Line subtotals are rounded once at the line level to avoid float drift.
 * - Document-level discount is capped at subtotalPaise and distributed
 *   proportionally across positive-value lines before tax calculation so
 *   exact paise conservation always holds.
 * - Intra-state splits taxTotalPaise with exact conservation (cgst + sgst === taxTotal).
 * - Inter-state assigns all taxTotalPaise to igstPaise.
 */
export function calculateDocumentTotals(
  input: CalculateDocumentTotalsInput,
): CalculateDocumentTotalsResult {
  const baseLines = input.items.map((item, index) => {
    const qty = Number.isFinite(item.quantity) && item.quantity >= 0 ? item.quantity : 0;
    const unitPrice = Number.isFinite(item.unitPricePaise) ? Math.round(item.unitPricePaise) : 0;
    const taxRateBps = Number.isFinite(item.taxRateBps) ? Math.max(0, Math.round(item.taxRateBps)) : 0;
    const lineSubtotalPaise = Math.round(qty * unitPrice);

    return {
      description: item.description.trim(),
      hsnSac: item.hsnSac ? item.hsnSac.trim() : null,
      quantity: qty,
      unit: item.unit?.trim() || 'unit',
      unitPricePaise: unitPrice,
      taxRateBps,
      lineSubtotalPaise,
      sortOrder: index,
    };
  });

  const subtotalPaise = baseLines.reduce((acc, line) => acc + line.lineSubtotalPaise, 0);
  const rawDiscount = Number.isFinite(input.discountPaise) ? Math.round(input.discountPaise ?? 0) : 0;
  const discountPaise = Math.min(Math.max(0, rawDiscount), Math.max(0, subtotalPaise));

  // Allocate discount proportionally across lines using integer math.
  const lineDiscounts: number[] = new Array<number>(baseLines.length).fill(0);
  if (discountPaise > 0 && subtotalPaise > 0) {
    let allocated = 0;
    let lastPositiveIndex = -1;

    for (let i = 0; i < baseLines.length; i++) {
      const line = baseLines[i];
      if (!line || line.lineSubtotalPaise <= 0) {
        continue;
      }
      const share = Math.floor((discountPaise * line.lineSubtotalPaise) / subtotalPaise);
      lineDiscounts[i] = share;
      allocated += share;
      lastPositiveIndex = i;
    }

    const remainder = discountPaise - allocated;
    if (remainder > 0 && lastPositiveIndex >= 0) {
      lineDiscounts[lastPositiveIndex] = (lineDiscounts[lastPositiveIndex] ?? 0) + remainder;
    }
  }

  let taxTotalPaise = 0;
  const items: CalculatedLineItem[] = baseLines.map((line, i) => {
    const lineDiscount = lineDiscounts[i] ?? 0;
    const taxablePaise = Math.max(0, line.lineSubtotalPaise - lineDiscount);
    const lineTaxPaise = Math.round((taxablePaise * line.taxRateBps) / 10000);
    const lineTotalPaise = taxablePaise + lineTaxPaise;
    taxTotalPaise += lineTaxPaise;

    return {
      description: line.description,
      hsnSac: line.hsnSac,
      quantity: line.quantity,
      unit: line.unit,
      unitPricePaise: line.unitPricePaise,
      taxRateBps: line.taxRateBps,
      lineSubtotalPaise: line.lineSubtotalPaise,
      lineTaxPaise,
      lineTotalPaise,
      sortOrder: line.sortOrder,
    };
  });

  const cgstPaise = input.isInterstate ? 0 : Math.floor(taxTotalPaise / 2);
  const sgstPaise = input.isInterstate ? 0 : taxTotalPaise - cgstPaise;
  const igstPaise = input.isInterstate ? taxTotalPaise : 0;
  const totalPaise = subtotalPaise - discountPaise + taxTotalPaise;

  return {
    items,
    subtotalPaise,
    discountPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    taxTotalPaise,
    totalPaise,
  };
}

/**
 * Atomically increments the fiscal-year sequence counter in Postgres and
 * returns the formatted document number: e.g. 'INV/2026-27/001'.
 */
export async function getNextDocumentNumber(
  db: Database,
  docType: 'quote' | 'invoice' | 'contract',
  prefix: string,
  date: Date = new Date(),
): Promise<string> {
  const fiscalYear = getIndianFiscalYear(date);
  const cleanPrefix = prefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || docType.toUpperCase();

  const rows = await db
    .insert(documentSequences)
    .values({
      docType,
      fiscalYear,
      prefix: cleanPrefix,
      lastNumber: 1,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [documentSequences.docType, documentSequences.fiscalYear],
      set: {
        lastNumber: sql`${documentSequences.lastNumber} + 1`,
        prefix: cleanPrefix,
        updatedAt: new Date(),
      },
    })
    .returning({ lastNumber: documentSequences.lastNumber });

  const lastNumber = rows[0]?.lastNumber ?? 1;
  return `${cleanPrefix}/${fiscalYear}/${String(lastNumber).padStart(3, '0')}`;
}

/**
 * Builds a standard NPCI UPI deep-link URI for payment QR codes.
 */
export function buildUpiUri(params: {
  upiId: string;
  payeeName: string;
  amountPaise: number;
  note: string;
  currency?: string;
}): string {
  const cleanUpi = params.upiId.trim();
  const amount = Math.max(0, Math.round(params.amountPaise)) / 100;
  const currency = (params.currency ?? 'INR').toUpperCase();
  const payee = encodeURIComponent(params.payeeName.trim().slice(0, 80));
  const note = encodeURIComponent(params.note.trim().slice(0, 80));
  return `upi://pay?pa=${cleanUpi}&pn=${payee}&am=${amount.toFixed(2)}&cu=${encodeURIComponent(currency)}&tn=${note}`;
}
