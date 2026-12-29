import { and, eq, inArray, lt, ne } from 'drizzle-orm';
import type { CurrencyCode } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { alertLogs, clients, documents, renewalsAssets, studioSettings } from '../db/schema.js';
import { sendEmailAlert, sendWhatsAppAlert } from '../services/alerts.js';
import { formatINR } from '../services/gst.js';

function diffDaysUtc(targetYmd: string, todayYmd: string): number {
  const targetMs = Date.parse(`${targetYmd}T00:00:00Z`);
  const todayMs = Date.parse(`${todayYmd}T00:00:00Z`);
  return Math.round((targetMs - todayMs) / 86_400_000);
}

async function hasAlertBeenSent(db: Database, alertKey: string): Promise<boolean> {
  const existing = await db
    .select({ id: alertLogs.id })
    .from(alertLogs)
    .where(eq(alertLogs.alertKey, alertKey))
    .limit(1);
  return existing.length > 0;
}

export async function runDailyAlerts(
  db: Database,
  env: Env,
  now: Date = new Date(),
): Promise<{ overdueMarked: number; alertsSent: number; alertsSkipped: number }> {
  const todayYmd = now.toISOString().slice(0, 10);
  let overdueMarked = 0;
  let alertsSent = 0;
  let alertsSkipped = 0;

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const settings = settingsRows[0];
  const studioName = settings?.studioName ?? 'Avunor Studio';
  const emailEnabled = settings?.emailAlertsEnabled ?? true;
  const whatsappEnabled = settings?.whatsappAlertsEnabled ?? false;
  const emailRecipient = settings?.alertEmailRecipient ?? settings?.email ?? env.OWNER_BOOTSTRAP_EMAIL ?? '';
  const whatsappRecipient = settings?.whatsappRecipient ?? settings?.phone ?? '';
  const invoiceReminderDays = settings?.invoiceReminderDays ?? [7, 0, -3, -7];
  const renewalAlertDays = settings?.renewalAlertDays ?? [30, 14, 7, 1];

  // 1. Auto-mark overdue invoices
  const newlyOverdue = await db
    .update(documents)
    .set({ status: 'overdue', updatedAt: now })
    .where(
      and(
        eq(documents.type, 'invoice'),
        inArray(documents.status, ['sent', 'viewed', 'partially_paid']),
        lt(documents.dueDate, todayYmd),
      ),
    )
    .returning({ id: documents.id });
  overdueMarked = newlyOverdue.length;

  // Helper to dispatch and record deduplicated alert
  const dispatch = async (params: {
    baseKey: string;
    entityType: 'invoice' | 'renewal';
    entityId: string;
    subject: string;
    html: string;
    whatsappBody: string;
    templateParams: string[];
  }): Promise<void> => {
    if (emailEnabled && emailRecipient) {
      const emailKey = `${params.baseKey}:email`;
      if (await hasAlertBeenSent(db, emailKey)) {
        alertsSkipped++;
      } else {
        const res = await sendEmailAlert(env, {
          to: emailRecipient,
          subject: params.subject,
          html: params.html,
        });
        await db
          .insert(alertLogs)
          .values({
            alertKey: emailKey,
            channel: 'email',
            entityType: params.entityType,
            entityId: params.entityId,
            recipient: emailRecipient,
            subject: params.subject,
            status: res.ok ? 'sent' : 'failed',
            errorMessage: res.ok ? null : res.detail,
            payloadJson: { detail: res.detail },
            sentAt: now,
          })
          .onConflictDoNothing();
        if (res.ok) alertsSent++;
        else alertsSkipped++;
      }
    }

    if (whatsappEnabled && whatsappRecipient) {
      const waKey = `${params.baseKey}:whatsapp`;
      if (await hasAlertBeenSent(db, waKey)) {
        alertsSkipped++;
      } else {
        const res = await sendWhatsAppAlert(env, {
          to: whatsappRecipient,
          bodyText: params.whatsappBody,
          templateParams: params.templateParams,
        });
        await db
          .insert(alertLogs)
          .values({
            alertKey: waKey,
            channel: 'whatsapp',
            entityType: params.entityType,
            entityId: params.entityId,
            recipient: whatsappRecipient,
            subject: params.subject,
            status: res.ok ? 'sent' : 'failed',
            errorMessage: res.ok ? null : res.detail,
            payloadJson: { detail: res.detail },
            sentAt: now,
          })
          .onConflictDoNothing();
        if (res.ok) alertsSent++;
        else alertsSkipped++;
      }
    }
  };

  // 2. Invoice due / overdue reminders
  const openInvoices = await db
    .select({
      id: documents.id,
      docNumber: documents.docNumber,
      status: documents.status,
      dueDate: documents.dueDate,
      currency: documents.currency,
      totalPaise: documents.totalPaise,
      amountPaidPaise: documents.amountPaidPaise,
      clientName: clients.name,
    })
    .from(documents)
    .leftJoin(clients, eq(documents.clientId, clients.id))
    .where(
      and(
        eq(documents.type, 'invoice'),
        inArray(documents.status, ['sent', 'viewed', 'partially_paid', 'overdue']),
      ),
    );

  for (const inv of openInvoices) {
    if (!inv.dueDate) continue;
    const balancePaise = Math.max(0, inv.totalPaise - inv.amountPaidPaise);
    if (balancePaise <= 0) continue;

    const deltaDays = diffDaysUtc(inv.dueDate, todayYmd);
    const shouldAlert =
      inv.status === 'overdue' || invoiceReminderDays.includes(deltaDays);
    if (!shouldAlert) continue;

    // For overdue invoices, fire on configured negative offsets or daily digest key
    if (inv.status === 'overdue' && !invoiceReminderDays.includes(deltaDays) && deltaDays < -30) {
      continue;
    }

    const amountText = formatINR(balancePaise, (inv.currency as CurrencyCode) || 'INR');
    const clientLabel = inv.clientName || 'Client';
    const timingLabel =
      deltaDays < 0
        ? `${Math.abs(deltaDays)} day(s) overdue`
        : deltaDays === 0
          ? 'due today'
          : `due in ${deltaDays} day(s)`;

    const baseKey =
      inv.status === 'overdue'
        ? `invoice:${inv.id}:overdue:${todayYmd}`
        : `invoice:${inv.id}:${deltaDays}d:${inv.dueDate}`;

    await dispatch({
      baseKey,
      entityType: 'invoice',
      entityId: inv.id,
      subject: `[${studioName}] Invoice ${inv.docNumber} is ${timingLabel} (${amountText})`,
      html: [
        `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e4e4e7;border-radius:10px;">`,
        `<h3 style="margin:0 0 8px;color:#18181b;">Invoice ${inv.docNumber} — ${timingLabel}</h3>`,
        `<p style="margin:0 0 6px;color:#3f3f46;">Client: <strong>${clientLabel}</strong></p>`,
        `<p style="margin:0 0 6px;color:#3f3f46;">Balance Due: <strong>${amountText}</strong></p>`,
        `<p style="margin:0;color:#71717a;font-size:13px;">Due Date: ${inv.dueDate}</p>`,
        `</div>`,
      ].join(''),
      whatsappBody: `${studioName}: Invoice ${inv.docNumber} for ${clientLabel} (${amountText}) is ${timingLabel}. Due: ${inv.dueDate}.`,
      templateParams: [inv.docNumber, clientLabel, `${amountText} (${timingLabel})`],
    });
  }

  // 3. Renewal alerts
  const activeRenewals = await db
    .select({
      id: renewalsAssets.id,
      name: renewalsAssets.name,
      category: renewalsAssets.category,
      provider: renewalsAssets.provider,
      renewsAt: renewalsAssets.renewsAt,
      costPaise: renewalsAssets.costPaise,
      currency: renewalsAssets.currency,
      status: renewalsAssets.status,
      clientName: clients.name,
    })
    .from(renewalsAssets)
    .leftJoin(clients, eq(renewalsAssets.clientId, clients.id))
    .where(ne(renewalsAssets.status, 'cancelled'));

  for (const renewal of activeRenewals) {
    const deltaDays = diffDaysUtc(renewal.renewsAt, todayYmd);

    // Update renewal status automatically if expired / expiring soon
    if (deltaDays < 0 && renewal.status !== 'expired') {
      await db
        .update(renewalsAssets)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(renewalsAssets.id, renewal.id));
    } else if (deltaDays >= 0 && deltaDays <= 14 && renewal.status === 'active') {
      await db
        .update(renewalsAssets)
        .set({ status: 'expiring_soon', updatedAt: now })
        .where(eq(renewalsAssets.id, renewal.id));
    }

    if (!renewalAlertDays.includes(deltaDays) && deltaDays !== 0) {
      continue;
    }

    const costText = formatINR(renewal.costPaise, (renewal.currency as CurrencyCode) || 'INR');
    const timingLabel = deltaDays === 0 ? 'renews today' : `renews in ${deltaDays} day(s)`;
    const baseKey = `renewal:${renewal.id}:${deltaDays}d:${renewal.renewsAt}`;

    await dispatch({
      baseKey,
      entityType: 'renewal',
      entityId: renewal.id,
      subject: `[${studioName}] Renewal: ${renewal.name} ${timingLabel} (${costText})`,
      html: [
        `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e4e4e7;border-radius:10px;">`,
        `<h3 style="margin:0 0 8px;color:#18181b;">${renewal.name} — ${timingLabel}</h3>`,
        `<p style="margin:0 0 6px;color:#3f3f46;">Category: <strong>${renewal.category}</strong>${renewal.provider ? ` (${renewal.provider})` : ''}</p>`,
        `<p style="margin:0 0 6px;color:#3f3f46;">Estimated Cost: <strong>${costText}</strong></p>`,
        renewal.clientName
          ? `<p style="margin:0 0 6px;color:#3f3f46;">Client: <strong>${renewal.clientName}</strong></p>`
          : '',
        `<p style="margin:0;color:#71717a;font-size:13px;">Renewal Date: ${renewal.renewsAt}</p>`,
        `</div>`,
      ].join(''),
      whatsappBody: `${studioName} Renewal Alert: ${renewal.name} (${renewal.category}) ${timingLabel} on ${renewal.renewsAt}. Cost: ${costText}.`,
      templateParams: [renewal.name, timingLabel, `${costText} on ${renewal.renewsAt}`],
    });

    await db
      .update(renewalsAssets)
      .set({ lastAlertedAt: now, updatedAt: now })
      .where(eq(renewalsAssets.id, renewal.id));
  }

  console.log(
    JSON.stringify({
      event: 'daily_alerts_complete',
      today: todayYmd,
      overdueMarked,
      alertsSent,
      alertsSkipped,
    }),
  );

  return { overdueMarked, alertsSent, alertsSkipped };
}
