import { describe, expect, it } from 'vitest';
import {
  buildUpiUri,
  calculateDocumentTotals,
  formatINR,
  formatPdfCurrency,
  getIndianFiscalYear,
} from '../src/server/services/gst';
import { encodeQrMatrix, qrMatrixToSvg } from '../src/server/services/qr';

describe('getIndianFiscalYear', () => {
  it('handles March 31 vs April 1 vs Dec 29 boundaries accurately', () => {
    expect(getIndianFiscalYear(new Date('2026-03-31T23:59:59Z'))).toBe('2025-26');
    expect(getIndianFiscalYear(new Date('2026-04-01T00:00:00Z'))).toBe('2026-27');
    expect(getIndianFiscalYear(new Date('2026-12-29T10:00:00Z'))).toBe('2026-27');
    expect(getIndianFiscalYear(new Date('2027-01-15T00:00:00Z'))).toBe('2026-27');
  });
});

describe('calculateDocumentTotals', () => {
  it('splits intra-state CGST + SGST with exact paise conservation (odd paise 101 -> 50 + 51)', () => {
    // 10100 paise subtotal @ 1% GST (100 bps) -> 101 paise tax -> CGST 50, SGST 51
    const result = calculateDocumentTotals({
      items: [
        {
          description: 'Micro service',
          quantity: 1,
          unitPricePaise: 10100,
          taxRateBps: 100,
        },
      ],
      isInterstate: false,
    });

    expect(result.subtotalPaise).toBe(10100);
    expect(result.taxTotalPaise).toBe(101);
    expect(result.cgstPaise).toBe(50);
    expect(result.sgstPaise).toBe(51);
    expect(result.cgstPaise + result.sgstPaise).toBe(result.taxTotalPaise);
    expect(result.igstPaise).toBe(0);
    expect(result.totalPaise).toBe(10201);
  });

  it('assigns full GST to IGST for inter-state supply', () => {
    const result = calculateDocumentTotals({
      items: [
        {
          description: 'Brand & Web Build',
          hsnSac: '998314',
          quantity: 1,
          unitPricePaise: 10000000, // ₹1,00,000.00
          taxRateBps: 1800,
        },
      ],
      isInterstate: true,
    });

    expect(result.subtotalPaise).toBe(10000000);
    expect(result.cgstPaise).toBe(0);
    expect(result.sgstPaise).toBe(0);
    expect(result.igstPaise).toBe(1800000);
    expect(result.taxTotalPaise).toBe(1800000);
    expect(result.totalPaise).toBe(11800000);
  });

  it('clamps discount to subtotal and computes tax on discounted amount', () => {
    const result = calculateDocumentTotals({
      items: [
        {
          description: 'Design Sprint',
          quantity: 1,
          unitPricePaise: 50000,
          taxRateBps: 1800,
        },
      ],
      discountPaise: 999999,
      isInterstate: false,
    });

    expect(result.discountPaise).toBe(50000);
    expect(result.taxTotalPaise).toBe(0);
    expect(result.totalPaise).toBe(0);

    const partial = calculateDocumentTotals({
      items: [
        {
          description: 'Design Sprint',
          quantity: 1,
          unitPricePaise: 100000,
          taxRateBps: 1800,
        },
      ],
      discountPaise: 20000,
      isInterstate: false,
    });

    expect(partial.subtotalPaise).toBe(100000);
    expect(partial.discountPaise).toBe(20000);
    expect(partial.taxTotalPaise).toBe(14400); // 18% of 80000
    expect(partial.cgstPaise).toBe(7200);
    expect(partial.sgstPaise).toBe(7200);
    expect(partial.totalPaise).toBe(94400);
  });

  it('supports 0% export USD invoice cleanly', () => {
    const result = calculateDocumentTotals({
      items: [
        {
          description: 'SaaS Dashboard Engineering',
          quantity: 2,
          unitPricePaise: 250000, // $2,500.00 each
          taxRateBps: 0,
        },
      ],
      isInterstate: true,
    });

    expect(result.subtotalPaise).toBe(500000);
    expect(result.taxTotalPaise).toBe(0);
    expect(result.igstPaise).toBe(0);
    expect(result.totalPaise).toBe(500000);
  });

  it('sums multi-line invoices with mixed quantities and rates accurately', () => {
    const result = calculateDocumentTotals({
      items: [
        { description: 'Discovery', quantity: 1.5, unitPricePaise: 200000, taxRateBps: 1800 },
        { description: 'UI System', quantity: 2, unitPricePaise: 150000, taxRateBps: 1800 },
        { description: 'Domain Pass-through', quantity: 1, unitPricePaise: 120000, taxRateBps: 0 },
      ],
      discountPaise: 20000,
      isInterstate: false,
    });

    expect(result.subtotalPaise).toBe(720000);
    expect(result.discountPaise).toBe(20000);
    expect(result.cgstPaise + result.sgstPaise).toBe(result.taxTotalPaise);
    expect(result.totalPaise).toBe(result.subtotalPaise - result.discountPaise + result.taxTotalPaise);
    expect(result.items).toHaveLength(3);
  });
});

describe('formatINR & formatPdfCurrency', () => {
  it('uses Indian lakh and crore grouping', () => {
    expect(formatINR(12500000, 'INR')).toBe('₹1,25,000.00');
    expect(formatINR(1000000000, 'INR')).toBe('₹1,00,00,000.00');
    expect(formatPdfCurrency(12500000, 'INR')).toBe('INR 1,25,000.00');
    expect(formatINR(50000, 'USD')).toBe('$500.00');
  });
});

describe('buildUpiUri & QR code generator', () => {
  it('builds a valid NPCI UPI URI and encodes a square QR matrix with finder patterns', () => {
    const uri = buildUpiUri({
      upiId: 'avunorstudio@okicici',
      payeeName: 'Avunor Studio',
      amountPaise: 11800000,
      note: 'INV/2026-27/001',
      currency: 'INR',
    });

    expect(uri).toContain('upi://pay?pa=avunorstudio@okicici');
    expect(uri).toContain('pn=Avunor%20Studio');
    expect(uri).toContain('am=118000.00');
    expect(uri).toContain('cu=INR');

    const matrix = encodeQrMatrix(uri);
    const size = matrix.length;
    expect(size).toBeGreaterThanOrEqual(21);
    for (const row of matrix) {
      expect(row).toHaveLength(size);
    }

    // Verify 7x7 finder patterns at top-left, top-right, bottom-left corners
    const checkFinder = (startR: number, startC: number) => {
      // Corners of finder outer border must be dark
      expect(matrix[startR]?.[startC]).toBe(true);
      expect(matrix[startR]?.[startC + 6]).toBe(true);
      expect(matrix[startR + 6]?.[startC]).toBe(true);
      expect(matrix[startR + 6]?.[startC + 6]).toBe(true);
      // Inner 3x3 center must be dark
      expect(matrix[startR + 3]?.[startC + 3]).toBe(true);
      // Ring inside border must be light
      expect(matrix[startR + 1]?.[startC + 1]).toBe(false);
    };

    checkFinder(0, 0);
    checkFinder(0, size - 7);
    checkFinder(size - 7, 0);

    const svg = qrMatrixToSvg(matrix, 220, 4);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain(`viewBox="0 0 ${size + 8} ${size + 8}"`);
    expect(svg).toContain('width="220" height="220"');
    expect(svg).toContain('<path d="M');
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('rejects payloads exceeding 213 bytes cleanly', () => {
    const oversized = 'A'.repeat(214);
    expect(() => encodeQrMatrix(oversized)).toThrow(/too long/i);
  });
});
