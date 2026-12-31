import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Bot,
  CheckCircle2,
  Cloud,
  Image as ImageIcon,
  Loader2,
  Save,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import type { AiProvider, StudioSettingsDTO } from '../../shared/types';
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

interface OAuthStatus {
  connected: boolean;
  email?: string | null;
  accountEmail?: string | null;
  updatedAt?: string | null;
  expiresAt?: string | null;
  configured?: boolean;
  model?: string;
}

const OPENAI_MODEL_PRESETS: readonly string[] = ['gpt-4.1-mini', 'gpt-4.1', 'gpt-5-mini'];
const GOOGLE_MODEL_PRESETS: readonly string[] = ['gemini-2.5-flash', 'gemini-2.5-pro'];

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
  const [googleOauthStatus, setGoogleOauthStatus] = useState<OAuthStatus>({ connected: false });
  const [openaiOauthStatus, setOpenaiOauthStatus] = useState<OAuthStatus>({ connected: false });
  const [aiProviderDraft, setAiProviderDraft] = useState<AiProvider>('openai');
  const [aiModelDraft, setAiModelDraft] = useState<string>('');
  const [savingAi, setSavingAi] = useState(false);
  const [aiSavedNotice, setAiSavedNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testingAlert, setTestingAlert] = useState(false);
  const [testAlertResult, setTestAlertResult] = useState<TestAlertResult | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [logoCacheBust, setLogoCacheBust] = useState<number>(Date.now());
  const [logoMissing, setLogoMissing] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [removingLogo, setRemovingLogo] = useState(false);
  const [logoNotice, setLogoNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const googleOutcome = params.get('google') ?? params.get('oauth');
    const openaiOutcome = params.get('openai');
    if (!googleOutcome && !openaiOutcome) return;

    setTab('ai');
    const reason = params.get('reason');

    if (openaiOutcome === 'connected') {
      setOauthNotice('ChatGPT (OpenAI OAuth) connected successfully.');
      setError(null);
      window.setTimeout(() => setOauthNotice(null), 5000);
    } else if (openaiOutcome === 'error') {
      setError(
        reason
          ? `OpenAI OAuth connection failed: ${reason}`
          : 'OpenAI OAuth connection failed. Please try again.',
      );
    } else if (googleOutcome === 'connected') {
      setOauthNotice('Google Cloud OAuth connected successfully.');
      setError(null);
      window.setTimeout(() => setOauthNotice(null), 5000);
    } else if (googleOutcome === 'error') {
      setError(
        reason
          ? `Google OAuth connection failed: ${reason}`
          : 'Google OAuth connection failed. Please try again.',
      );
    }

    params.delete('google');
    params.delete('openai');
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
      const [sRes, gRes, oRes] = await Promise.all([
        apiFetch<StudioSettingsDTO | { settings: StudioSettingsDTO }>('/api/v1/settings'),
        apiFetch<OAuthStatus>('/api/v1/settings/google-oauth/status').catch(() => ({
          connected: false,
        })),
        apiFetch<OAuthStatus>('/api/v1/settings/openai-oauth/status').catch(() => ({
          connected: false,
        })),
      ]);
      const data = 'settings' in sRes ? sRes.settings : sRes;
      setSettings(data);
      setLogoMissing(!data.logoR2Key);
      setRenewalDaysInput((data.renewalAlertDays ?? [30, 14, 7, 1]).join(', '));
      setInvoiceDaysInput((data.invoiceReminderDays ?? [7, 3, 1]).join(', '));
      setAiProviderDraft(data.aiProvider === 'google' ? 'google' : 'openai');
      setAiModelDraft(data.aiModel ?? '');
      setGoogleOauthStatus(gRes);
      setOpenaiOauthStatus(oRes);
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
          legalName: settings.legalName?.trim() || null,
          email: settings.email?.trim() || null,
          phone: settings.phone?.trim() || null,
          website: settings.website?.trim() || null,
          address: settings.address?.trim() || null,
          gstin: settings.gstin?.trim().toUpperCase() || null,
          pan: settings.pan?.trim().toUpperCase() || null,
          stateCode: settings.stateCode?.trim() || null,
          defaultCurrency: settings.defaultCurrency,
          defaultTaxRateBps: settings.defaultTaxRateBps,
          invoicePrefix: settings.invoicePrefix,
          quotePrefix: settings.quotePrefix,
          contractPrefix: settings.contractPrefix,
          defaultPaymentTerms: settings.defaultPaymentTerms?.trim() || null,
          defaultNotes: settings.defaultNotes?.trim() || null,
          bankAccountName: settings.bankAccountName?.trim() || null,
          bankName: settings.bankName?.trim() || null,
          bankAccountNumber: settings.bankAccountNumber?.trim() || null,
          bankIfsc: settings.bankIfsc?.trim().toUpperCase() || null,
          upiId: settings.upiId?.trim() || null,
          renewalAlertDays: parseDays(renewalDaysInput),
          invoiceReminderDays: parseDays(invoiceDaysInput),
          whatsappAlertsEnabled: settings.whatsappAlertsEnabled,
          emailAlertsEnabled: settings.emailAlertsEnabled,
          whatsappRecipient: settings.whatsappRecipient?.trim() || null,
          alertEmailRecipient: settings.alertEmailRecipient?.trim() || null,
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

  const handleSelectLogoFile = (file: File | null) => {
    if (logoPreviewUrl) {
      URL.revokeObjectURL(logoPreviewUrl);
      setLogoPreviewUrl(null);
    }
    if (!file) {
      setLogoFile(null);
      return;
    }
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      setError('Please choose a PNG or JPEG image for the studio logo.');
      setLogoFile(null);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Logo file must be 2 MB or smaller.');
      setLogoFile(null);
      return;
    }
    setError(null);
    setLogoFile(file);
    setLogoPreviewUrl(URL.createObjectURL(file));
  };

  const handleUploadLogo = async () => {
    if (!logoFile) return;
    setUploadingLogo(true);
    setError(null);
    setLogoNotice(null);
    try {
      const formData = new FormData();
      formData.append('file', logoFile);
      const res = await apiFetch<{ logoR2Key: string; logoUrl: string }>(
        '/api/v1/settings/logo',
        {
          method: 'POST',
          body: formData,
        },
      );
      if (logoPreviewUrl) {
        URL.revokeObjectURL(logoPreviewUrl);
        setLogoPreviewUrl(null);
      }
      setLogoFile(null);
      setLogoMissing(false);
      setLogoCacheBust(Date.now());
      updateField('logoR2Key', res.logoR2Key);
      setLogoNotice('Logo uploaded. All invoices, quotes, and contracts will now include it.');
      window.dispatchEvent(new CustomEvent('avunor-logo-updated', { detail: { removed: false } }));
      window.setTimeout(() => setLogoNotice(null), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload studio logo.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    if (!window.confirm('Remove the studio logo from invoices, quotes, contracts, and the sidebar?')) {
      return;
    }
    setRemovingLogo(true);
    setError(null);
    setLogoNotice(null);
    try {
      await apiFetch('/api/v1/settings/logo', { method: 'DELETE' });
      if (logoPreviewUrl) {
        URL.revokeObjectURL(logoPreviewUrl);
        setLogoPreviewUrl(null);
      }
      setLogoFile(null);
      setLogoMissing(true);
      updateField('logoR2Key', null);
      setLogoNotice('Studio logo removed.');
      window.dispatchEvent(new CustomEvent('avunor-logo-updated', { detail: { removed: true } }));
      window.setTimeout(() => setLogoNotice(null), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove studio logo.');
    } finally {
      setRemovingLogo(false);
    }
  };

  const handleSelectAiProvider = (nextProvider: AiProvider) => {
    setAiProviderDraft(nextProvider);
    const trimmed = aiModelDraft.trim();
    if (nextProvider === 'openai' && (!trimmed || trimmed.startsWith('gemini-'))) {
      setAiModelDraft(OPENAI_MODEL_PRESETS[0] ?? 'gpt-4.1-mini');
    } else if (nextProvider === 'google' && (!trimmed || trimmed.startsWith('gpt-'))) {
      setAiModelDraft(GOOGLE_MODEL_PRESETS[0] ?? 'gemini-2.5-flash');
    }
  };

  const handleSaveAiProvider = async () => {
    setSavingAi(true);
    setError(null);
    setAiSavedNotice(null);
    try {
      const res = await apiFetch<{ settings: StudioSettingsDTO }>('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          aiProvider: aiProviderDraft,
          aiModel: aiModelDraft.trim() || null,
        }),
      });
      setSettings(res.settings);
      setAiProviderDraft(res.settings.aiProvider);
      setAiModelDraft(res.settings.aiModel ?? '');
      setAiSavedNotice('Active AI provider saved.');
      window.setTimeout(() => setAiSavedNotice(null), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save AI provider settings.');
    } finally {
      setSavingAi(false);
    }
  };

  const handleConnectOpenAI = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ url?: string; authUrl?: string }>(
        '/api/v1/settings/openai-oauth/start',
      );
      const target = res.url ?? res.authUrl;
      if (target) {
        window.location.href = target;
      } else {
        setError('OpenAI OAuth start URL was not returned by the server.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate OpenAI OAuth.');
    }
  };

  const handleDisconnectOpenAI = async () => {
    if (!window.confirm('Disconnect the linked ChatGPT (OpenAI OAuth) account?')) return;
    setError(null);
    try {
      await apiFetch('/api/v1/settings/openai-oauth', { method: 'DELETE' });
      setOpenaiOauthStatus((prev) => ({
        connected: false,
        configured: prev.configured,
        model: prev.model,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect ChatGPT account.');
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
      setGoogleOauthStatus((prev) => ({
        connected: false,
        configured: prev.configured,
      }));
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

  const connectedGoogleEmail = googleOauthStatus.email ?? googleOauthStatus.accountEmail;
  const connectedOpenAIEmail = openaiOauthStatus.email ?? openaiOauthStatus.accountEmail;
  const activeModelPresets =
    aiProviderDraft === 'openai' ? OPENAI_MODEL_PRESETS : GOOGLE_MODEL_PRESETS;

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

      <div className="no-scrollbar mb-5 flex w-full flex-nowrap gap-1 overflow-x-auto rounded-[8px] border border-[#E5E5E0] bg-white p-1 sm:w-fit">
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
              'shrink-0 whitespace-nowrap rounded-[6px] px-3.5 py-2 text-xs font-medium transition-colors sm:py-1.5',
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
        <div className="max-w-3xl space-y-5">
          {/* Studio Logo Upload Section */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                  Studio Logo
                </h2>
                <p className="mt-0.5 text-xs text-[#52525B]">
                  Shown on invoices, quotes, contracts, and sidebar. PNG or JPEG, max 2 MB.
                </p>
              </div>
              {logoNotice ? (
                <Badge tone="emerald">
                  <CheckCircle2 className="h-3 w-3" />
                  {logoNotice}
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="flex h-16 w-40 shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-dashed border-[#D4D4CE] bg-[#FAFAF8] p-2">
                {logoPreviewUrl ? (
                  <img
                    src={logoPreviewUrl}
                    alt="Selected logo preview"
                    className="max-h-full max-w-full object-contain"
                  />
                ) : !logoMissing && settings.logoR2Key ? (
                  <img
                    src={`/api/public/logo?v=${logoCacheBust}`}
                    alt="Studio logo"
                    onError={() => setLogoMissing(true)}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-[#71717A]">
                    <ImageIcon className="h-4 w-4" />
                    No logo uploaded
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[#D4D4CE] bg-white px-3 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F4F4F1] sm:h-8">
                  <Upload className="h-3.5 w-3.5" />
                  Choose Image
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className="sr-only"
                    onChange={(e) => handleSelectLogoFile(e.target.files?.[0] ?? null)}
                  />
                </label>

                <Button
                  size="sm"
                  disabled={!logoFile || uploadingLogo}
                  onClick={() => void handleUploadLogo()}
                >
                  {uploadingLogo ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  {uploadingLogo ? 'Uploading…' : 'Upload Logo'}
                </Button>

                {settings.logoR2Key && !logoMissing ? (
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={removingLogo}
                    onClick={() => void handleRemoveLogo()}
                  >
                    {removingLogo ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
            {logoFile ? (
              <p className="text-[11px] text-[#52525B]">
                Ready to upload: <span className="font-mono text-[#111827]">{logoFile.name}</span>{' '}
                ({Math.round(logoFile.size / 1024)} KB)
              </p>
            ) : null}
          </Card>

          <Card className="space-y-4">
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
                label="GSTIN (optional)"
                placeholder="Leave blank if not GST-registered"
                value={settings.gstin ?? ''}
                onChange={(e) => updateField('gstin', e.target.value.toUpperCase() || null)}
              />
              <Input
                label="PAN (optional)"
                placeholder="Optional"
                value={settings.pan ?? ''}
                onChange={(e) => updateField('pan', e.target.value.toUpperCase() || null)}
              />
              <Select
                label="State Code (optional)"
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
                min="0"
                max="100"
                step="any"
                placeholder="0"
                hint="Use 0 if your studio does not charge GST."
                value={String(settings.defaultTaxRateBps / 100)}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = raw === '' ? 0 : Number.parseFloat(raw);
                  const safePct = Number.isFinite(parsed) ? Math.min(100, Math.max(0, parsed)) : 0;
                  updateField('defaultTaxRateBps', Math.round(safePct * 100));
                }}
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
        </div>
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
        <div className="max-w-4xl space-y-4">
          {oauthNotice ? (
            <div className="rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3 text-xs font-medium text-[#065F46]">
              {oauthNotice}
            </div>
          ) : null}

          {/* Active AI Provider & Model Selector */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8]">
                  <Sparkles className="h-4 w-4 text-[#111827]" />
                </div>
                <div className="min-w-0">
                  <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                    Active AI Provider &amp; Model
                  </h2>
                  <p className="mt-0.5 text-xs text-[#52525B]">
                    Choose which OAuth-connected provider powers the AI Ops Assistant drawer.
                  </p>
                </div>
              </div>
              {aiSavedNotice ? (
                <Badge tone="emerald">
                  <CheckCircle2 className="h-3 w-3" />
                  {aiSavedNotice}
                </Badge>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectAiProvider('openai')}
                className={cn(
                  'flex min-h-[56px] items-start justify-between gap-3 rounded-[9px] border p-3.5 text-left transition-colors',
                  aiProviderDraft === 'openai'
                    ? 'border-[#18181B] bg-[#FAFAF8] ring-1 ring-[#18181B]/10'
                    : 'border-[#E5E5E0] bg-white hover:border-[#D4D4CE]',
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#111827]">
                    ChatGPT (OpenAI OAuth)
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#52525B]">
                    Uses Sign in with ChatGPT subscription tokens
                  </p>
                </div>
                <span
                  className={cn(
                    'mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 transition-colors',
                    aiProviderDraft === 'openai'
                      ? 'border-[#18181B] bg-[#18181B] shadow-[inset_0_0_0_3px_#FFFFFF]'
                      : 'border-[#D4D4CE] bg-white',
                  )}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                onClick={() => handleSelectAiProvider('google')}
                className={cn(
                  'flex min-h-[56px] items-start justify-between gap-3 rounded-[9px] border p-3.5 text-left transition-colors',
                  aiProviderDraft === 'google'
                    ? 'border-[#18181B] bg-[#FAFAF8] ring-1 ring-[#18181B]/10'
                    : 'border-[#E5E5E0] bg-white hover:border-[#D4D4CE]',
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#111827]">
                    Gemini (Google OAuth)
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#52525B]">
                    Uses Google Cloud Generative Language OAuth 2.0
                  </p>
                </div>
                <span
                  className={cn(
                    'mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 transition-colors',
                    aiProviderDraft === 'google'
                      ? 'border-[#18181B] bg-[#18181B] shadow-[inset_0_0_0_3px_#FFFFFF]'
                      : 'border-[#D4D4CE] bg-white',
                  )}
                  aria-hidden="true"
                />
              </button>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1 space-y-2">
                <Input
                  label="Model ID"
                  placeholder={
                    aiProviderDraft === 'openai'
                      ? (openaiOauthStatus.model ?? 'gpt-4.1-mini')
                      : 'gemini-2.5-flash'
                  }
                  value={aiModelDraft}
                  onChange={(e) => setAiModelDraft(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[#71717A]">Presets:</span>
                  {activeModelPresets.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setAiModelDraft(preset)}
                      className={cn(
                        'rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors',
                        aiModelDraft.trim() === preset
                          ? 'border-[#18181B] bg-[#18181B] text-white'
                          : 'border-[#E5E5E0] bg-white text-[#3F3F46] hover:border-[#D4D4CE]',
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
              <Button
                disabled={savingAi}
                onClick={() => void handleSaveAiProvider()}
                className="w-full sm:w-auto sm:mb-6"
              >
                {savingAi ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {savingAi ? 'Saving…' : 'Save Provider'}
              </Button>
            </div>
          </Card>

          {/* Side-by-side OAuth Connection Cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* ChatGPT (OpenAI OAuth 2.0) */}
            <Card className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8]">
                    <Bot className="h-4 w-4 text-[#111827]" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                        ChatGPT (OpenAI OAuth 2.0)
                      </h2>
                      {settings.aiProvider === 'openai' ? (
                        <Badge tone="blue">Active</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#52525B]">
                      Official &ldquo;Sign in with ChatGPT&rdquo; OAuth 2.0 with PKCE and{' '}
                      <code className="font-mono text-[11px] text-[#27272A]">
                        chatgpt.tokens.use.direct
                      </code>{' '}
                      — zero static API keys stored in the browser or codebase.
                    </p>
                  </div>
                </div>
                <Badge
                  tone={openaiOauthStatus.connected ? 'emerald' : 'neutral'}
                  className="w-fit shrink-0"
                >
                  {openaiOauthStatus.connected ? 'Connected' : 'Not connected'}
                </Badge>
              </div>

              <div className="flex-1 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-4 py-3 text-xs text-[#3F3F46]">
                {openaiOauthStatus.connected ? (
                  <p>
                    Connected as{' '}
                    <strong className="font-medium text-[#111827]">
                      {connectedOpenAIEmail ?? 'ChatGPT Account'}
                    </strong>
                    {openaiOauthStatus.updatedAt
                      ? ` (updated ${new Date(openaiOauthStatus.updatedAt).toLocaleDateString('en-IN')})`
                      : ''}
                    . Ready for AI Ops Agent tool calling.
                  </p>
                ) : (
                  <p>
                    No ChatGPT account linked yet. Connect to power the AI Ops Assistant via OpenAI OAuth 2.0.
                  </p>
                )}
              </div>

              {openaiOauthStatus.configured === false ? (
                <div className="rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]">
                  Server OpenAI OAuth credentials are not yet configured. Set{' '}
                  <code className="font-mono">OPENAI_OAUTH_CLIENT_ID</code> and{' '}
                  <code className="font-mono">OAUTH_ENCRYPTION_KEY</code> in your Vercel environment variables before connecting.
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={openaiOauthStatus.configured === false}
                  onClick={() => void handleConnectOpenAI()}
                >
                  {openaiOauthStatus.connected ? 'Reconnect ChatGPT' : 'Connect ChatGPT'}
                </Button>
                {openaiOauthStatus.connected ? (
                  <Button variant="secondary" onClick={() => void handleDisconnectOpenAI()}>
                    <Unlink className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                ) : null}
              </div>
            </Card>

            {/* Gemini (Google Cloud OAuth 2.0) */}
            <Card className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8]">
                    <Cloud className="h-4 w-4 text-[#111827]" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                        Gemini (Google Cloud OAuth 2.0)
                      </h2>
                      {settings.aiProvider === 'google' ? (
                        <Badge tone="blue">Active</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#52525B]">
                      Authenticates via official Google Cloud OAuth 2.0 — zero static API keys are stored in the browser or codebase.
                    </p>
                  </div>
                </div>
                <Badge
                  tone={googleOauthStatus.connected ? 'emerald' : 'neutral'}
                  className="w-fit shrink-0"
                >
                  {googleOauthStatus.connected ? 'Connected' : 'Not connected'}
                </Badge>
              </div>

              <div className="flex-1 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-4 py-3 text-xs text-[#3F3F46]">
                {googleOauthStatus.connected ? (
                  <p>
                    Connected as{' '}
                    <strong className="font-medium text-[#111827]">
                      {connectedGoogleEmail ?? 'Google Workspace Account'}
                    </strong>
                    {googleOauthStatus.updatedAt
                      ? ` (updated ${new Date(googleOauthStatus.updatedAt).toLocaleDateString('en-IN')})`
                      : ''}
                    . AI Ops Agent streaming and tool calls are active.
                  </p>
                ) : (
                  <p>
                    No Google account linked yet. Connect to enable live streaming responses with Gemini in the AI Ops Assistant drawer.
                  </p>
                )}
              </div>

              {googleOauthStatus.configured === false ? (
                <div className="rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]">
                  Server OAuth credentials are not yet configured. Set{' '}
                  <code className="font-mono">GOOGLE_OAUTH_CLIENT_ID</code>,{' '}
                  <code className="font-mono">GOOGLE_OAUTH_CLIENT_SECRET</code>, and{' '}
                  <code className="font-mono">OAUTH_ENCRYPTION_KEY</code> in your deployment environment before connecting.
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={googleOauthStatus.configured === false}
                  onClick={() => void handleConnectGoogle()}
                >
                  {googleOauthStatus.connected ? 'Reconnect Google Account' : 'Connect Google Account'}
                </Button>
                {googleOauthStatus.connected ? (
                  <Button variant="secondary" onClick={() => void handleDisconnectGoogle()}>
                    <Unlink className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                ) : null}
              </div>
            </Card>
          </div>
        </div>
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
                  <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                    <span className="font-medium text-[#111827]">Email</span>
                    <Badge
                      tone={testAlertResult.email.ok ? 'emerald' : 'crimson'}
                      className="max-w-full whitespace-normal break-words"
                    >
                      {testAlertResult.email.ok ? 'Sent' : 'Failed'}: {testAlertResult.email.detail}
                    </Badge>
                  </div>
                ) : null}
                {testAlertResult.whatsapp ? (
                  <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                    <span className="font-medium text-[#111827]">WhatsApp</span>
                    <Badge
                      tone={testAlertResult.whatsapp.ok ? 'emerald' : 'crimson'}
                      className="max-w-full whitespace-normal break-words"
                    >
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
