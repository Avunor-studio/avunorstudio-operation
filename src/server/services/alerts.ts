import type { Database } from '../db/client.js';
import { studioSettings } from '../db/schema.js';

export interface AlertResult {
  ok: boolean;
  detail: string;
}

export async function sendEmailAlert(
  env: Env,
  params: { to: string; subject: string; html: string },
): Promise<AlertResult> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, detail: 'RESEND_API_KEY not configured' };
  }
  const recipient = params.to.trim();
  if (!recipient) {
    return { ok: false, detail: 'Email recipient is empty' };
  }

  const from = env.EMAIL_FROM?.trim() || 'Avunor Ops <alerts@avunor.studio>';

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: params.subject,
        html: params.html,
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      return { ok: false, detail: `Resend HTTP ${res.status}: ${errorText.slice(0, 240)}` };
    }

    const body = (await res.json()) as { id?: string };
    return { ok: true, detail: body.id ? `sent:${body.id}` : 'sent' };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendWhatsAppAlert(
  env: Env,
  params: { to: string; bodyText: string; templateParams?: string[] },
): Promise<AlertResult> {
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const accessToken = env.WHATSAPP_ACCESS_TOKEN?.trim();

  if (!phoneNumberId || !accessToken) {
    return { ok: false, detail: 'WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN not configured' };
  }

  const cleanTo = params.to.replace(/[^0-9]/g, '');
  if (!cleanTo) {
    return { ok: false, detail: 'WhatsApp recipient phone number is empty or invalid' };
  }

  const templateName = env.WHATSAPP_TEMPLATE_NAME?.trim();
  const payload = templateName
    ? {
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'en' },
          components:
            params.templateParams && params.templateParams.length > 0
              ? [
                  {
                    type: 'body',
                    parameters: params.templateParams.map((text) => ({
                      type: 'text',
                      text: text.slice(0, 250),
                    })),
                  },
                ]
              : undefined,
        },
      }
    : {
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'text',
        text: {
          preview_url: false,
          body: params.bodyText.slice(0, 4096),
        },
      };

  try {
    const res = await fetch(`https://graph.facebook.com/v22.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errorText = await res.text();
      return { ok: false, detail: `WhatsApp HTTP ${res.status}: ${errorText.slice(0, 240)}` };
    }

    const body = (await res.json()) as { messages?: Array<{ id?: string }> };
    const messageId = body.messages?.[0]?.id;
    return { ok: true, detail: messageId ? `sent:${messageId}` : 'sent' };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendTestAlerts(
  db: Database,
  env: Env,
  channels: { email?: boolean; whatsapp?: boolean } = { email: true, whatsapp: true },
): Promise<{
  email?: AlertResult;
  whatsapp?: AlertResult;
}> {
  const settingsRows = await db.select().from(studioSettings).limit(1);
  const settings = settingsRows[0];
  const studioName = settings?.studioName ?? 'Avunor Studio';
  const nowIso = new Date().toISOString();

  const results: { email?: AlertResult; whatsapp?: AlertResult } = {};

  if (channels.email !== false) {
    const recipient = settings?.alertEmailRecipient ?? settings?.email ?? env.OWNER_BOOTSTRAP_EMAIL ?? '';
    if (!recipient) {
      results.email = { ok: false, detail: 'No alert email recipient configured in studio settings' };
    } else {
      results.email = await sendEmailAlert(env, {
        to: recipient,
        subject: `[${studioName}] Test Alert Notification`,
        html: [
          `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e4e4e7;border-radius:12px;">`,
          `<h2 style="margin:0 0 8px;color:#18181b;">${studioName} Alert Test</h2>`,
          `<p style="margin:0 0 12px;color:#3f3f46;line-height:1.5;">Your automated email alerting pipeline is active and connected.</p>`,
          `<p style="margin:0;color:#71717a;font-size:12px;">Sent at ${nowIso}</p>`,
          `</div>`,
        ].join(''),
      });
    }
  }

  if (channels.whatsapp !== false) {
    const recipient = settings?.whatsappRecipient ?? settings?.phone ?? '';
    if (!recipient) {
      results.whatsapp = { ok: false, detail: 'No WhatsApp recipient configured in studio settings' };
    } else {
      results.whatsapp = await sendWhatsAppAlert(env, {
        to: recipient,
        bodyText: `${studioName} Alert Test: Your WhatsApp Cloud API alerting pipeline is working (${nowIso}).`,
        templateParams: [studioName, 'Test alert verification', nowIso],
      });
    }
  }

  return results;
}
