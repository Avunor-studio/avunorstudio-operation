import { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCircle2, Cloud, Save, Unlink } from 'lucide-react';
import type { StudioSettingsDTO } from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { INDIAN_STATE_CODES } from '../lib/format';
import {
  AccessDenied,
  Badge,
  Button,
  Card,
  cn,
  ErrorBanner,
  Input,
  PageHeader,
  Select,
  Textarea,
} from '../components/Ui';

type SettingsTab = 'studio' | 'bank' | 'ai' | 'alerts';

interface GoogleOAuthStatus {
  connected: boolean;
  email?: string | null;
  accountEmail?: string | null;
  expiresAt?: string | null;
  configured?: boolean;
}

interface AlertChannelResult {
  ok: boolean;
  detail: string;
}

interface TestAlertResult {
  email?: AlertChannelResult;
  whatsapp?: AlertChannelResult;
}

interface TestAlertResponse {
  result: TestAlertResult;
}

export function SettingsPage() {
  const { can } = usePermissions();
  const canManage = can('settings.manage');

  const [tab, setTab] = useState<SettingsTab>('studio');
  const [settings, setSettings] = useState<StudioSettingsDTO | null>(null);
  const [renewalDaysInput, setRenewalDaysInput] = useState('30, 14, 7, 1');
  const [invoiceDaysInput, setInvoiceDaysInput] = useState('7, 3, 1, -3');
  const [oauthStatus, setOauthStatus] = useState<GoogleOAuthStatus>({ connected: false });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testingAlert, setTestingAlert] = useState(false);
  const [testAlertResult, setTestAlertResult] = useState<TestAlertResult | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('google') ?? params.get('oauth');
    if (!outcome) return;

    setTab('ai');
    if (outcome === 'connected') {
      setOauthNotice('Google Cloud OAuth connected successfully.');
      setError(null);
      window.setTimeout(() => setOauthNotice(null), 5000);
    } else if (outcome === 'error') {
      const reason = params.get('reason');
      setError(
        reason
          ? `Google OAuth connection failed: ${reason}`
          : 'Google OAuth connection failed. Please try again.',
      );
    }

    params.delete('google');
    params.delete('oauth');
    params.delete('reason');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, oRes] = await Promise.all([
        apiFetch<StudioSettingsDTO | { settings: StudioSettingsDTO }>('/api/v1/settings'),
        apiFetch<GoogleOAuthStatus>('/api/v1/settings/google-oauth/status').catch(() => ({
          connected: false,
        })),
      ]);
      const data = 'settings' in sRes ? sRes.settings : sRes;
      setSettings(data);
      setRenewalDaysInput((data.renewalAlertDays ?? [30, 14, 7, 1]).join(', '));
      setInvoiceDaysInput((data.invoiceReminderDays ?? [7, 3, 1]).join(', '));
      setOauthStatus(oRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  if (!canManage) {
    return <AccessDenied permission="settings.manage" />;
  }

  const updateField = <K extends keyof StudioSettingsDTO>(
    key: K,
    value: StudioSettingsDTO[K],
  ) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const parseDays = (raw: string): number[] =>
    raw
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n));

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      await apiFetch('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          studioName: settings.studioName,
          legalName: settings.legalName,
          email: settings.email,
          phone: settings.phone,
          website: settings.website,
          address: settings.address,
          gstin: settings.gstin,
          pan: settings.pan,
          stateCode: settings.stateCode,
          defaultCurrency: settings.defaultCurrency,
          defaultTaxRateBps: settings.defaultTaxRateBps,
          invoicePrefix: settings.invoicePrefix,
          quotePrefix: settings.quotePrefix,
          contractPrefix: settings.contractPrefix,
          defaultPaymentTerms: settings.defaultPaymentTerms,
          defaultNotes: settings.defaultNotes,
          bankAccountName: settings.bankAccountName,
          bankName: settings.bankName,
          bankAccountNumber: settings.bankAccountNumber,
          bankIfsc: settings.bankIfsc,
          upiId: settings.upiId,
          renewalAlertDays: parseDays(renewalDaysInput),
          invoiceReminderDays: parseDays(invoiceDaysInput),
          whatsappAlertsEnabled: settings.whatsappAlertsEnabled,
          emailAlertsEnabled: settings.emailAlertsEnabled,
          whatsappRecipient: settings.whatsappRecipient,
          alertEmailRecipient: settings.alertEmailRecipient,
        }),
      });
      setSavedNotice('Settings saved.');
      window.setTimeout(() => setSavedNotice(null), 2500);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleConnectGoogle = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ url?: string; authUrl?: string }>(
        '/api/v1/settings/google-oauth/start',
      );
      const target = res.url ?? res.authUrl;
      if (target) {
        window.location.href = target;
      } else {
        setError('OAuth start URL was not returned by the server.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate Google OAuth.');
    }
  };

  const handleDisconnectGoogle = async () => {
    if (!window.confirm('Disconnect the linked Google Cloud OAuth account?')) return;
    setError(null);
    try {
      await apiFetch('/api/v1/settings/google-oauth', { method: 'DELETE' });
      setOauthStatus({ connected: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect Google account.');
    }
  };

  const handleTestAlert = async () => {
    setTestingAlert(true);
    setError(null);
    setTestAlertResult(null);
    try {
      const res = await apiFetch<TestAlertResponse>('/api/v1/settings/test-alert', {
        method: 'POST',
      });
      setTestAlertResult(res.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test alert failed.');
    } finally {
      setTestingAlert(false);
    }
  };

  const connectedEmail = oauthStatus.email ?? oauthStatus.accountEmail;

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Studio identity, GST defaults, bank/UPI payout details, AI OAuth, and alerts."
        actions={
          <div className="flex items-center gap-2">
            {savedNotice ? (
              <Badge tone="emerald">
                <CheckCircle2 className="h-3 w-3" />
                {savedNotice}
              </Badge>
            ) : null}
            {tab !== 'ai' && settings ? (
              <Button size="sm" disabled={saving} onClick={() => void handleSave()}>
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving…' : 'Save Settings'}
              </Button>
            ) : null}
          </div>
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="mb-5 flex flex-wrap gap-1 rounded-[8px] border border-[#E5E5E0] bg-white p-1 w-fit">
        {(
          [
            { id: 'studio', label: 'Studio & GST' },
            { id: 'bank', label: 'Bank & UPI' },
            { id: 'ai', label: 'AI Agent (OAuth)' },
            { id: 'alerts', label: 'Email & WhatsApp Alerts' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={cn(
              'rounded-[6px] px-3.5 py-1.5 text-xs font-medium transition-colors',
              tab === item.id ? 'bg-[#18181B] text-white' : 'text-[#52525B] hover:text-[#111827]',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading || !settings ? (
        <Card>
          <p className="py-8 text-center text-sm text-[#52525B]">Loading settings…</p>
        </Card>
      ) : null}

      {!loading && settings && tab === 'studio' ? (
        <Card className="max-w-3xl space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Studio Name"
              value={settings.studioName}
              onChange={(e) => updateField('studioName', e.target.value)}
            />
            <Input
              label="Legal Entity Name"
              value={settings.legalName ?? ''}
              onChange={(e) => updateField('legalName', e.target.value || null)}
            />
            <Input
              label="Email"
              type="email"
              value={settings.email ?? ''}
              onChange={(e) => updateField('email', e.target.value || null)}
            />
            <Input
              label="Phone"
              value={settings.phone ?? ''}
              onChange={(e) => updateField('phone', e.target.value || null)}
            />
            <Input
              label="GSTIN"
              value={settings.gstin ?? ''}
              onChange={(e) => updateField('gstin', e.target.value.toUpperCase() || null)}
            />
            <Input
              label="PAN"
              value={settings.pan ?? ''}
              onChange={(e) => updateField('pan', e.target.value.toUpperCase() || null)}
            />
            <Select
              label="State Code"
              value={settings.stateCode ?? ''}
              onChange={(e) => updateField('stateCode', e.target.value || null)}
            >
              <option value="">Select state…</option>
              {INDIAN_STATE_CODES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} — {s.name}
                </option>
              ))}
            </Select>
            <Input
              label="Default GST Rate (%)"
              type="number"
              value={String(settings.defaultTaxRateBps / 100)}
              onChange={(e) =>
                updateField('defaultTaxRateBps', Math.round((Number(e.target.value) || 0) * 100))
              }
            />
            <Input
              label="Invoice Prefix"
              value={settings.invoicePrefix}
              onChange={(e) => updateField('invoicePrefix', e.target.value)}
            />
            <Input
              label="Quote Prefix"
              value={settings.quotePrefix}
              onChange={(e) => updateField('quotePrefix', e.target.value)}
            />
            <Input
              label="Contract Prefix"
              value={settings.contractPrefix}
              onChange={(e) => updateField('contractPrefix', e.target.value)}
            />
          </div>
          <Textarea
            label="Registered Studio Address"
            rows={3}
            value={settings.address ?? ''}
            onChange={(e) => updateField('address', e.target.value || null)}
          />
        </Card>
      ) : null}

      {!loading && settings && tab === 'bank' ? (
        <Card className="max-w-2xl space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Bank Account Name"
              value={settings.bankAccountName ?? ''}
              onChange={(e) => updateField('bankAccountName', e.target.value || null)}
            />
            <Input
              label="Bank Name"
              value={settings.bankName ?? ''}
              onChange={(e) => updateField('bankName', e.target.value || null)}
            />
            <Input
              label="Account Number"
              value={settings.bankAccountNumber ?? ''}
              onChange={(e) => updateField('bankAccountNumber', e.target.value || null)}
            />
            <Input
              label="IFSC Code"
              value={settings.bankIfsc ?? ''}
              onChange={(e) => updateField('bankIfsc', e.target.value.toUpperCase() || null)}
            />
            <div className="sm:col-span-2">
              <Input
                label="UPI VPA (ID)"
                placeholder="avunorstudio@okicici"
                value={settings.upiId ?? ''}
                onChange={(e) => updateField('upiId', e.target.value || null)}
                hint="A scannable UPI QR code is automatically generated and embedded on every public INR invoice."
              />
            </div>
          </div>
          <div className="rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] p-3.5 text-xs text-[#065F46]">
            {settings.upiId
              ? `Live UPI QR active for ${settings.upiId}. Clients can scan directly from /invoice/:token.`
              : 'Add a UPI VPA above to auto-embed scannable QR codes on INR invoices.'}
          </div>
        </Card>
      ) : null}

      {!loading && settings && tab === 'ai' ? (
        <Card className="max-w-2xl space-y-4">
          {oauthNotice ? (
            <div className="rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3 text-xs font-medium text-[#065F46]">
              {oauthNotice}
            </div>
          ) : null}

          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8]">
                <Cloud className="h-4 w-4 text-[#111827]" />
              </div>
              <div>
                <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                  Google Cloud OAuth 2.0
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[#52525B]">
                  The AI Ops Assistant authenticates via official Google Cloud OAuth 2.0 — zero static API keys are stored in the browser or codebase.
                </p>
              </div>
            </div>
            <Badge tone={oauthStatus.connected ? 'emerald' : 'neutral'}>
              {oauthStatus.connected ? 'Connected' : 'Not connected'}
            </Badge>
          </div>

          <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-4 py-3 text-xs text-[#3F3F46]">
            {oauthStatus.connected ? (
              <p>
                Connected as{' '}
                <strong className="font-medium text-[#111827]">
                  {connectedEmail ?? 'Google Workspace Account'}
                </strong>
                . AI Ops Agent streaming and tool calls are active.
              </p>
            ) : (
              <p>
                No Google account linked yet. Connect to enable live streaming responses in the AI Ops Assistant drawer.
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button onClick={() => void handleConnectGoogle()}>
              {oauthStatus.connected ? 'Reconnect Google Account' : 'Connect Google Account'}
            </Button>
            {oauthStatus.connected ? (
              <Button variant="secondary" onClick={() => void handleDisconnectGoogle()}>
                <Unlink className="h-3.5 w-3.5" />
                Disconnect
              </Button>
            ) : null}
          </div>
        </Card>
      ) : null}

      {!loading && settings && tab === 'alerts' ? (
        <Card className="max-w-2xl space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex items-start gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5">
              <input
                type="checkbox"
                checked={settings.emailAlertsEnabled}
                onChange={(e) => updateField('emailAlertsEnabled', e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <p className="text-xs font-semibold text-[#111827]">Email Alerts</p>
                <p className="text-[11px] text-[#52525B]">
                  Send renewal and overdue invoice digests by email.
                </p>
              </div>
            </label>
            <label className="flex items-start gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5">
              <input
                type="checkbox"
                checked={settings.whatsappAlertsEnabled}
                onChange={(e) => updateField('whatsappAlertsEnabled', e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <p className="text-xs font-semibold text-[#111827]">WhatsApp Cloud API</p>
                <p className="text-[11px] text-[#52525B]">
                  Deliver urgent reminders straight to studio WhatsApp.
                </p>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Alert Recipient Email"
              type="email"
              placeholder="ops@avunorstudio.com"
              value={settings.alertEmailRecipient ?? ''}
              onChange={(e) => updateField('alertEmailRecipient', e.target.value || null)}
            />
            <Input
              label="WhatsApp Recipient Number"
              placeholder="+919876543210"
              value={settings.whatsappRecipient ?? ''}
              onChange={(e) => updateField('whatsappRecipient', e.target.value || null)}
            />
            <Input
              label="Renewal Reminder Days (comma-separated)"
              value={renewalDaysInput}
              onChange={(e) => setRenewalDaysInput(e.target.value)}
              hint="e.g. 30, 14, 7, 1"
            />
            <Input
              label="Invoice Reminder Days (comma-separated)"
              value={invoiceDaysInput}
              onChange={(e) => setInvoiceDaysInput(e.target.value)}
              hint="Negative numbers = days after due date (e.g. -3)."
            />
          </div>

          <div className="border-t border-[#E5E5E0] pt-4">
            <Button
              variant="secondary"
              disabled={testingAlert}
              onClick={() => void handleTestAlert()}
            >
              <Bell className="h-3.5 w-3.5" />
              {testingAlert ? 'Sending test…' : 'Send Test Alert'}
            </Button>

            {testAlertResult ? (
              <div className="mt-3 space-y-2 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3 text-xs">
                {testAlertResult.email ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#111827]">Email</span>
                    <Badge tone={testAlertResult.email.ok ? 'emerald' : 'crimson'}>
                      {testAlertResult.email.ok ? 'Sent' : 'Failed'}: {testAlertResult.email.detail}
                    </Badge>
                  </div>
                ) : null}
                {testAlertResult.whatsapp ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#111827]">WhatsApp</span>
                    <Badge tone={testAlertResult.whatsapp.ok ? 'emerald' : 'crimson'}>
                      {testAlertResult.whatsapp.ok ? 'Sent' : 'Failed'}: {testAlertResult.whatsapp.detail}
                    </Badge>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
