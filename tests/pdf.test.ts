import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type {
  ClientDTO,
  ContractDTO,
  DocumentDTO,
  DocumentItemDTO,
  PaymentDTO,
  StudioSettingsDTO,
} from '../src/shared/types';
import { loadStudioLogo, renderContractPdf, renderDocumentPdf, type PdfLogoAsset } from '../src/server/services/pdf';
import { createVercelBlobBucket } from '../src/server/lib/storage';

const mockStudio: StudioSettingsDTO = {
  id: '00000000-0000-4000-8000-000000000001',
  studioName: 'Avunor Studio',
  legalName: 'Avunor Studio LLP',
  email: 'billing@avunor.studio',
  phone: '+91 98765 43210',
  website: 'https://avunor.studio',
  address: 'Koramangala 4th Block\nBengaluru — 560034',
  gstin: '29AABCA1234F1Z5',
  pan: 'AABCA1234F',
  stateCode: '29',
  defaultCurrency: 'INR',
  defaultTaxRateBps: 1800,
  invoicePrefix: 'INV',
  quotePrefix: 'QT',
  contractPrefix: 'CTR',
  defaultPaymentTerms: 'Payment due within 14 days via UPI or NEFT/IMPS.',
  defaultNotes: 'Thank you for partnering with “Avunor Studio” — we appreciate your business!',
  bankAccountName: 'Avunor Studio LLP',
  bankName: 'HDFC Bank',
  bankAccountNumber: '50200012345678',
  bankIfsc: 'HDFC0001234',
  upiId: 'avunorstudio@okicici',
  logoR2Key: null,
  renewalAlertDays: [30, 14, 7, 1],
  invoiceReminderDays: [7, 0, -3, -7],
  whatsappAlertsEnabled: false,
  emailAlertsEnabled: true,
  whatsappRecipient: null,
  alertEmailRecipient: 'billing@avunor.studio',
  aiProvider: 'openai',
  aiModel: null,
  updatedAt: '2026-12-29T00:00:00.000Z',
};

const mockClient: ClientDTO = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Riya Sharma',
  companyName: 'Acme Design Co.',
  email: 'riya@acmedesign.in',
  phone: '+91 99999 00000',
  whatsapp: '+91 99999 00000',
  billingAddress: 'Indiranagar, Bengaluru 560038',
  gstin: '29AABCU9603R1ZM',
  pan: 'AABCU9603R',
  stateCode: '29',
  currency: 'INR',
  notes: null,
  isArchived: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const baseItems: DocumentItemDTO[] = [
  {
    id: '00000000-0000-4000-8000-000000000010',
    documentId: '00000000-0000-4000-8000-000000000100',
    description: 'Brand Identity & Web Platform — Phase 1 (“Launch” ₹1,00,000)',
    hsnSac: '998314',
    quantity: 1,
    unit: 'project',
    unitPricePaise: 10000000,
    taxRateBps: 1800,
    lineSubtotalPaise: 10000000,
    lineTaxPaise: 1800000,
    lineTotalPaise: 11800000,
    sortOrder: 0,
  },
];

function assertPdfHeader(bytes: Uint8Array) {
  expect(bytes.byteLength).toBeGreaterThan(500);
  const header = new TextDecoder().decode(bytes.slice(0, 5));
  expect(header).toBe('%PDF-');
}

describe('renderDocumentPdf', () => {
  it('renders an unpaid INR GST invoice with UPI QR code', async () => {
    const doc: DocumentDTO = {
      id: '00000000-0000-4000-8000-000000000100',
      type: 'invoice',
      docNumber: 'INV/2026-27/001',
      status: 'sent',
      clientId: mockClient.id,
      projectId: null,
      convertedFromQuoteId: null,
      title: 'Website Build — Phase 1',
      currency: 'INR',
      issueDate: '2026-12-29',
      dueDate: '2027-01-12',
      validUntil: null,
      isInterstate: false,
      subtotalPaise: 10000000,
      discountPaise: 0,
      cgstPaise: 900000,
      sgstPaise: 900000,
      igstPaise: 0,
      taxTotalPaise: 1800000,
      totalPaise: 11800000,
      amountPaidPaise: 0,
      balanceDuePaise: 11800000,
      notes: 'Includes ₹ symbol, em—dash, and “smart quotes” ‘test’.',
      terms: 'Net 14 days.',
      shareToken: 'share-token-test-123456',
      pdfR2Key: null,
      sentAt: '2026-12-29T00:00:00.000Z',
      viewedAt: null,
      paidAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const bytes = await renderDocumentPdf(doc, baseItems, [], mockStudio, mockClient);
    assertPdfHeader(bytes);
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('renders a paid invoice with PAID badge and payment history', async () => {
    const doc: DocumentDTO = {
      id: '00000000-0000-4000-8000-000000000101',
      type: 'invoice',
      docNumber: 'INV/2026-27/002',
      status: 'paid',
      clientId: mockClient.id,
      projectId: null,
      convertedFromQuoteId: null,
      title: 'Retainer — Dec 2026',
      currency: 'INR',
      issueDate: '2026-12-01',
      dueDate: '2026-12-15',
      validUntil: null,
      isInterstate: false,
      subtotalPaise: 10000000,
      discountPaise: 0,
      cgstPaise: 900000,
      sgstPaise: 900000,
      igstPaise: 0,
      taxTotalPaise: 1800000,
      totalPaise: 11800000,
      amountPaidPaise: 11800000,
      balanceDuePaise: 0,
      notes: null,
      terms: null,
      shareToken: 'share-token-test-paid',
      pdfR2Key: null,
      sentAt: '2026-12-01T00:00:00.000Z',
      viewedAt: null,
      paidAt: '2026-12-10T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    };

    const payments: PaymentDTO[] = [
      {
        id: '00000000-0000-4000-8000-000000000200',
        documentId: doc.id,
        amountPaise: 11800000,
        method: 'upi',
        reference: 'UTR1234567890',
        paidAt: '2026-12-10',
        notes: null,
        recordedBy: null,
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    ];

    const bytes = await renderDocumentPdf(doc, baseItems, payments, mockStudio, mockClient);
    assertPdfHeader(bytes);
  });

  it('renders an international USD export invoice with WinAnsi-sanitized text', async () => {
    const usdDoc: DocumentDTO = {
      id: '00000000-0000-4000-8000-000000000102',
      type: 'invoice',
      docNumber: 'INV/2026-27/003',
      status: 'sent',
      clientId: mockClient.id,
      projectId: null,
      convertedFromQuoteId: null,
      title: 'Export Services — “Global” Launch',
      currency: 'USD',
      issueDate: '2026-12-29',
      dueDate: '2027-01-12',
      validUntil: null,
      isInterstate: true,
      subtotalPaise: 500000,
      discountPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      taxTotalPaise: 0,
      totalPaise: 500000,
      amountPaidPaise: 0,
      balanceDuePaise: 500000,
      notes: 'Export under LUT — zero-rated supply. Note: ₹ not charged, “USD” only.',
      terms: 'Wire transfer — Net 14.',
      shareToken: 'share-token-test-usd',
      pdfR2Key: null,
      sentAt: '2026-12-29T00:00:00.000Z',
      viewedAt: null,
      paidAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const usdItems: DocumentItemDTO[] = [
      {
        ...baseItems[0]!,
        description: 'Frontend Architecture — Q1 “Modernization” & Performance',
        unitPricePaise: 500000,
        taxRateBps: 0,
        lineSubtotalPaise: 500000,
        lineTaxPaise: 0,
        lineTotalPaise: 500000,
      },
    ];

    const bytes = await renderDocumentPdf(usdDoc, usdItems, [], mockStudio, {
      ...mockClient,
      currency: 'USD',
      gstin: null,
    });
    assertPdfHeader(bytes);
  });
});

describe('renderContractPdf', () => {
  const longTerms = Array.from({ length: 18 }, (_, i) =>
    `## Section ${i + 1} — Deliverable Terms\n\nAvunor Studio agrees to deliver milestone ${i + 1} — including “responsive UI”, QA, and deployment handoff — subject to ₹1,00,000 fee schedules.\n\n- Deliverable item A for phase ${i + 1}\n- Deliverable item B for phase ${i + 1}\n`,
  ).join('\n');

  it('renders a valid multi-page PDF for a draft contract', async () => {
    const draftContract: ContractDTO = {
      id: '00000000-0000-4000-8000-000000000300',
      contractNumber: 'CTR/2026-27/001',
      clientId: mockClient.id,
      projectId: null,
      title: 'Master Services Agreement — 2026–27',
      bodyMarkdown: longTerms,
      status: 'draft',
      valuePaise: 50000000,
      currency: 'INR',
      effectiveDate: '2026-12-29',
      expiresAt: '2027-12-28',
      shareToken: 'contract-share-token-draft',
      signedByName: null,
      signedByEmail: null,
      signedAt: null,
      signatureIp: null,
      pdfR2Key: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const bytes = await renderContractPdf(draftContract, mockStudio, mockClient);
    assertPdfHeader(bytes);
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it('renders a valid multi-page PDF for a signed contract with Digital Signature Certificate', async () => {
    const signedContract: ContractDTO = {
      id: '00000000-0000-4000-8000-000000000301',
      contractNumber: 'CTR/2026-27/002',
      clientId: mockClient.id,
      projectId: null,
      title: 'Signed Web Design & Development Agreement',
      bodyMarkdown: longTerms,
      status: 'signed',
      valuePaise: 50000000,
      currency: 'INR',
      effectiveDate: '2026-12-29',
      expiresAt: '2027-12-28',
      shareToken: 'contract-share-token-signed',
      signedByName: 'Riya Sharma',
      signedByEmail: 'riya@acmedesign.in',
      signedAt: '2026-12-29T10:30:00.000Z',
      signatureIp: '203.0.113.42',
      pdfR2Key: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T10:30:00.000Z',
    };

    const bytes = await renderContractPdf(signedContract, mockStudio, mockClient);
    assertPdfHeader(bytes);
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it('embeds a valid 1x1 PNG logo cleanly in both document and contract PDFs', async () => {
    // Minimal valid 1x1 RGBA PNG
    const oneByOnePng = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      ),
    );
    const logoAsset: PdfLogoAsset = {
      bytes: oneByOnePng,
      contentType: 'image/png',
    };

    const doc: DocumentDTO = {
      id: '00000000-0000-4000-8000-000000000199',
      type: 'invoice',
      docNumber: 'INV/2026-27/099',
      status: 'sent',
      clientId: mockClient.id,
      projectId: null,
      convertedFromQuoteId: null,
      title: 'Logo Test Invoice',
      currency: 'INR',
      issueDate: '2026-12-29',
      dueDate: '2027-01-12',
      validUntil: null,
      isInterstate: false,
      subtotalPaise: 10000000,
      discountPaise: 0,
      cgstPaise: 900000,
      sgstPaise: 900000,
      igstPaise: 0,
      taxTotalPaise: 1800000,
      totalPaise: 11800000,
      amountPaidPaise: 0,
      balanceDuePaise: 11800000,
      notes: null,
      terms: null,
      shareToken: 'share-token-logo-test',
      pdfR2Key: null,
      sentAt: null,
      viewedAt: null,
      paidAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const docWithLogo = await renderDocumentPdf(doc, baseItems, [], mockStudio, mockClient, logoAsset);
    const docWithoutLogo = await renderDocumentPdf(doc, baseItems, [], mockStudio, mockClient, null);
    assertPdfHeader(docWithLogo);
    expect(docWithLogo.byteLength).toBeGreaterThan(docWithoutLogo.byteLength);

    const contract: ContractDTO = {
      id: '00000000-0000-4000-8000-000000000399',
      contractNumber: 'CTR/2026-27/099',
      clientId: mockClient.id,
      projectId: null,
      title: 'Logo Test Agreement',
      bodyMarkdown: '## Terms\n\nSimple agreement terms.',
      status: 'draft',
      valuePaise: 10000000,
      currency: 'INR',
      effectiveDate: '2026-12-29',
      expiresAt: null,
      shareToken: 'contract-logo-test',
      signedByName: null,
      signedByEmail: null,
      signedAt: null,
      signatureIp: null,
      pdfR2Key: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const contractWithLogo = await renderContractPdf(contract, mockStudio, mockClient, logoAsset);
    const contractWithoutLogo = await renderContractPdf(contract, mockStudio, mockClient, null);
    assertPdfHeader(contractWithLogo);
    expect(contractWithLogo.byteLength).toBeGreaterThan(contractWithoutLogo.byteLength);

    // Invalid image bytes should never throw
    const badLogoPdf = await renderDocumentPdf(doc, baseItems, [], mockStudio, mockClient, {
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: 'image/png',
    });
    assertPdfHeader(badLogoPdf);

    // loadStudioLogo round-trip via storage bucket
    const bucket = createVercelBlobBucket();
    await bucket.put('studio/logo-test.png', oneByOnePng, {
      httpMetadata: { contentType: 'image/png' },
    });
    const loaded = await loadStudioLogo({ STUDIO_FILES: bucket } as Env, 'studio/logo-test.png');
    expect(loaded).not.toBeNull();
    expect(loaded?.contentType).toBe('image/png');
    expect(loaded?.bytes.byteLength).toBe(oneByOnePng.byteLength);
    expect(await loadStudioLogo({ STUDIO_FILES: bucket } as Env, null)).toBeNull();
    expect(await loadStudioLogo({ STUDIO_FILES: bucket } as Env, 'studio/missing.png')).toBeNull();
  });
});
