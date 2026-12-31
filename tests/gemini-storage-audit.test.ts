import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { BlobNotFoundError } from '@vercel/blob';
import { AGENT_TOOLS } from '../src/server/agent/tools';
import {
  callGeminiWithOAuth,
  sanitizeGeminiSchema,
} from '../src/server/agent/gemini-provider';
import { buildAlternatingGeminiContents } from '../src/server/agent/orchestrator';
import { createVercelEnv } from '../src/server/lib/vercel-env';
import type { AppEnv, AuthContext } from '../src/server/lib/context';
import type { PermissionKey } from '../src/shared/permissions';
import agentRoute from '../src/server/routes/agent';
import documentsRoute from '../src/server/routes/documents';
import { renderDocumentPdf } from '../src/server/services/pdf';
import type {
  ClientDTO,
  DocumentDTO,
  DocumentItemDTO,
  StudioSettingsDTO,
} from '../src/shared/types';

vi.mock('@vercel/blob', async () => {
  const actual = await vi.importActual<typeof import('@vercel/blob')>('@vercel/blob');
  return {
    ...actual,
    get: vi.fn(),
    del: vi.fn(),
    put: vi.fn(),
  };
});

import * as vercelBlob from '@vercel/blob';
import { createVercelBlobBucket } from '../src/server/lib/storage';

const FORBIDDEN_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$defs',
  'definitions',
  'additionalProperties',
  'default',
  'examples',
]);

const VALID_GEMINI_TYPES = new Set([
  'OBJECT',
  'STRING',
  'INTEGER',
  'NUMBER',
  'BOOLEAN',
  'ARRAY',
]);

function assertValidGeminiSchema(node: unknown, path: string): void {
  expect(node && typeof node === 'object' && !Array.isArray(node), `${path} must be an object`).toBe(
    true,
  );
  const rec = node as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    expect(FORBIDDEN_SCHEMA_KEYS.has(key), `${path} must not contain "${key}"`).toBe(false);
  }
  if (typeof rec.type === 'string') {
    expect(VALID_GEMINI_TYPES.has(rec.type), `${path}.type "${rec.type}" invalid`).toBe(true);
  }
  if (rec.properties && typeof rec.properties === 'object' && !Array.isArray(rec.properties)) {
    for (const [propName, propSchema] of Object.entries(rec.properties as Record<string, unknown>)) {
      assertValidGeminiSchema(propSchema, `${path}.properties.${propName}`);
    }
  }
  if (rec.items) {
    assertValidGeminiSchema(rec.items, `${path}.items`);
  }
}

function makeAuth(permissions: PermissionKey[]): AuthContext {
  return {
    member: {
      id: '00000000-0000-4000-8000-000000000001',
      clerkUserId: null,
      email: 'owner@avunor.studio',
      fullName: 'Owner',
      avatarUrl: null,
      title: 'Owner',
      status: 'active',
      isOwner: true,
      roles: [],
      allowOverrides: [],
      denyOverrides: [],
      highestRolePosition: 100,
      lastSeenAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    roles: [],
    permissions,
    highestRolePosition: 100,
    assignedProjectIds: [],
    devBypass: false,
  };
}

describe('Gemini v1beta schema & provider readiness', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates all AGENT_TOOLS parametersJsonSchema comply with Gemini v1beta OpenAPI subset', () => {
    for (const tool of AGENT_TOOLS) {
      assertValidGeminiSchema(tool.parametersJsonSchema, tool.name);
      const sanitized = sanitizeGeminiSchema(tool.parametersJsonSchema);
      expect(sanitized).toEqual(tool.parametersJsonSchema);
    }
  });

  it('sanitizeGeminiSchema recursively strips unsupported JSON Schema keywords', () => {
    const raw = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'OBJECT',
      additionalProperties: false,
      properties: {
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            additionalProperties: false,
            default: {},
            properties: {
              name: { type: 'STRING', examples: ['foo'] },
            },
          },
        },
      },
    };

    expect(sanitizeGeminiSchema(raw)).toEqual({
      type: 'OBJECT',
      properties: {
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING' },
            },
          },
        },
      },
    });
  });

  it('callGeminiWithOAuth formats Google JSON errors cleanly and sends optional x-goog-user-project', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Request had insufficient authentication scopes.',
            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(
      callGeminiWithOAuth({
        accessToken: 'ya29.test',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        functionDeclarations: [],
        userProject: 'avunor-ops-gcp',
      }),
    ).rejects.toThrow(
      'Gemini API HTTP 403 (PERMISSION_DENIED): Request had insufficient authentication scopes. [ACCESS_TOKEN_SCOPE_INSUFFICIENT]',
    );

    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)['x-goog-user-project']).toBe('avunor-ops-gcp');
  });

  it('callGeminiWithOAuth omits thought parts and preserves thoughtSignature on functionCall parts', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: 'Checking invoices now.' },
                  {
                    functionCall: { name: 'list_invoices', args: { overdueOnly: true } },
                    thoughtSignature: 'sig-abc-123',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await callGeminiWithOAuth({
      accessToken: 'ya29.test',
      model: 'gemini-2.5-flash',
      systemPrompt: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'show overdue' }] }],
      functionDeclarations: [],
    });

    expect(result.text).toBe('Checking invoices now.');
    expect(result.functionCalls).toEqual([{ name: 'list_invoices', args: { overdueOnly: true } }]);
    expect(result.rawParts).toEqual([
      { text: 'Checking invoices now.' },
      {
        functionCall: { name: 'list_invoices', args: { overdueOnly: true } },
        thoughtSignature: 'sig-abc-123',
      },
    ]);
  });

  it('buildAlternatingGeminiContents drops leading model turns and merges consecutive roles', () => {
    const contents = buildAlternatingGeminiContents([
      { role: 'assistant', content: 'stray leading message' },
      { role: 'user', content: 'hello' },
      { role: 'user', content: 'any updates?' },
      { role: 'assistant', content: 'I prepared an action.' },
      { role: 'assistant', content: 'Executed approved action.' },
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 'thanks' },
    ]);

    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'hello' }, { text: 'any updates?' }] },
      {
        role: 'model',
        parts: [{ text: 'I prepared an action.' }, { text: 'Executed approved action.' }],
      },
      { role: 'user', parts: [{ text: 'thanks' }] },
    ]);
  });
});

describe('Vercel Blob storage error handling', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('returns null on BlobNotFoundError in get() and ignores missing keys in delete()', async () => {
    vi.mocked(vercelBlob.get).mockRejectedValueOnce(new BlobNotFoundError());
    vi.mocked(vercelBlob.del).mockRejectedValueOnce(new BlobNotFoundError());

    const bucket = createVercelBlobBucket('vercel_blob_rw_test_token');
    expect(await bucket.get('missing/file.pdf')).toBeNull();
    await expect(bucket.delete('missing/file.pdf')).resolves.toBeUndefined();
  });

  it('rethrows non-404 errors from Vercel Blob get() and delete()', async () => {
    vi.mocked(vercelBlob.get).mockRejectedValueOnce(new Error('Network timeout'));
    vi.mocked(vercelBlob.del).mockRejectedValueOnce(new Error('Permission denied'));

    const bucket = createVercelBlobBucket('vercel_blob_rw_test_token');
    await expect(bucket.get('err/file.pdf')).rejects.toThrow('Network timeout');
    await expect(bucket.delete('err/file.pdf')).rejects.toThrow('Permission denied');
  });
});

describe('Env normalization, route UUID validation, and non-GST PDF', () => {
  it('createVercelEnv strips trailing slashes from APP_URL', () => {
    const env = createVercelEnv({ APP_URL: 'https://avunor-ops.vercel.app///' });
    expect(env.APP_URL).toBe('https://avunor-ops.vercel.app');
  });

  it('returns 400 instead of 500 for non-UUID params on agent and document routes', async () => {
    const testApp = new Hono<AppEnv>();
    testApp.use('*', async (c, next) => {
      c.set('auth', makeAuth(['agent.use', 'agent.approve_writes', 'invoices.view', 'invoices.manage']));
      c.set('db', {} as AppEnv['Variables']['db']);
      await next();
    });
    testApp.route('/agent', agentRoute);
    testApp.route('/documents', documentsRoute);

    expect((await testApp.request('/agent/threads/not-a-uuid')).status).toBe(400);
    expect(
      (
        await testApp.request('/agent/approvals/not-a-uuid/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approved: true }),
        })
      ).status,
    ).toBe(400);
    expect((await testApp.request('/documents/not-a-uuid')).status).toBe(400);
    expect((await testApp.request('/documents/not-a-uuid/pdf')).status).toBe(400);
  });

  it('renders a clean non-GST invoice PDF when taxTotalPaise === 0', async () => {
    const doc: DocumentDTO = {
      id: '00000000-0000-4000-8000-000000000500',
      type: 'invoice',
      docNumber: 'INV/2026-27/010',
      status: 'draft',
      clientId: '00000000-0000-4000-8000-000000000002',
      projectId: null,
      convertedFromQuoteId: null,
      title: 'Design Sprint',
      currency: 'INR',
      issueDate: '2026-12-29',
      dueDate: '2027-01-12',
      validUntil: null,
      isInterstate: false,
      subtotalPaise: 5000000,
      discountPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      taxTotalPaise: 0,
      totalPaise: 5000000,
      amountPaidPaise: 0,
      balanceDuePaise: 5000000,
      notes: null,
      terms: null,
      shareToken: 'share-token-non-gst',
      pdfR2Key: null,
      sentAt: null,
      viewedAt: null,
      paidAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };
    const items: DocumentItemDTO[] = [
      {
        id: '00000000-0000-4000-8000-000000000501',
        documentId: doc.id,
        description: 'UI Design Sprint',
        hsnSac: null,
        quantity: 1,
        unit: 'sprint',
        unitPricePaise: 5000000,
        taxRateBps: 0,
        lineSubtotalPaise: 5000000,
        lineTaxPaise: 0,
        lineTotalPaise: 5000000,
        sortOrder: 0,
      },
    ];
    const studio: StudioSettingsDTO = {
      id: '00000000-0000-4000-8000-000000000001',
      studioName: 'Avunor Studio',
      legalName: null,
      email: 'billing@avunor.studio',
      phone: null,
      website: null,
      address: null,
      gstin: null,
      pan: null,
      stateCode: null,
      defaultCurrency: 'INR',
      defaultTaxRateBps: 0,
      invoicePrefix: 'INV',
      quotePrefix: 'QT',
      contractPrefix: 'CTR',
      defaultPaymentTerms: null,
      defaultNotes: null,
      bankAccountName: null,
      bankName: null,
      bankAccountNumber: null,
      bankIfsc: null,
      upiId: null,
      logoR2Key: null,
      renewalAlertDays: [30, 14, 7, 1],
      invoiceReminderDays: [7, 3, 1],
      whatsappAlertsEnabled: false,
      emailAlertsEnabled: true,
      whatsappRecipient: null,
      alertEmailRecipient: null,
      aiProvider: 'openai',
      aiModel: null,
      updatedAt: '2026-12-29T00:00:00.000Z',
    };
    const client: ClientDTO = {
      id: doc.clientId,
      name: 'Client Name',
      companyName: null,
      email: null,
      phone: null,
      whatsapp: null,
      billingAddress: null,
      gstin: null,
      pan: null,
      stateCode: null,
      currency: 'INR',
      notes: null,
      isArchived: false,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };

    const bytes = await renderDocumentPdf(doc, items, [], studio, client);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
  });
});
