import { describe, expect, it, vi } from 'vitest';
import { sendEmailAlert, sendWhatsAppAlert } from '../src/server/services/alerts';

describe('sendEmailAlert', () => {
  it('handles missing RESEND_API_KEY gracefully without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await sendEmailAlert({} as Env, {
      to: 'ops@avunor.studio',
      subject: 'Test',
      html: '<p>Hi</p>',
    });

    expect(result.ok).toBe(false);
    expect(result.detail).toContain('RESEND_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends the exact Resend API payload', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const env = {
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'Avunor Ops <ops@avunor.studio>',
    } as unknown as Env;

    const result = await sendEmailAlert(env, {
      to: 'founder@avunor.studio',
      subject: 'Invoice Overdue',
      html: '<p>INV-001 is overdue</p>',
    });

    expect(result).toEqual({ ok: true, detail: 'sent:email_123' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer re_test_key',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: 'Avunor Ops <ops@avunor.studio>',
      to: ['founder@avunor.studio'],
      subject: 'Invoice Overdue',
      html: '<p>INV-001 is overdue</p>',
    });
  });
});

describe('sendWhatsAppAlert', () => {
  it('handles missing WhatsApp credentials gracefully without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await sendWhatsAppAlert({} as Env, {
      to: '+919876543210',
      bodyText: 'Renewal reminder',
    });

    expect(result.ok).toBe(false);
    expect(result.detail).toContain('WHATSAPP_PHONE_NUMBER_ID');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends the exact Meta WhatsApp Cloud API v22.0 text payload', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.123' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const env = {
      WHATSAPP_PHONE_NUMBER_ID: '100200300400',
      WHATSAPP_ACCESS_TOKEN: 'meta_token_abc',
    } as unknown as Env;

    const result = await sendWhatsAppAlert(env, {
      to: '+91 98765-43210',
      bodyText: 'Domain avunor.studio renews in 7 days.',
    });

    expect(result).toEqual({ ok: true, detail: 'sent:wamid.123' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://graph.facebook.com/v22.0/100200300400/messages');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer meta_token_abc',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'text',
      text: {
        preview_url: false,
        body: 'Domain avunor.studio renews in 7 days.',
      },
    });
  });

  it('sends the exact Meta WhatsApp Cloud API v22.0 template payload when configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.tpl1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const env = {
      WHATSAPP_PHONE_NUMBER_ID: '100200300400',
      WHATSAPP_ACCESS_TOKEN: 'meta_token_abc',
      WHATSAPP_TEMPLATE_NAME: 'studio_alert',
    } as unknown as Env;

    const result = await sendWhatsAppAlert(env, {
      to: '+919876543210',
      bodyText: 'Fallback text',
      templateParams: ['INV/2026-27/001', 'Acme', '₹1,18,000.00'],
    });

    expect(result).toEqual({ ok: true, detail: 'sent:wamid.tpl1' });
    const [, init] = fetchSpy.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'template',
      template: {
        name: 'studio_alert',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'INV/2026-27/001' },
              { type: 'text', text: 'Acme' },
              { type: 'text', text: '₹1,18,000.00' },
            ],
          },
        ],
      },
    });
  });
});
