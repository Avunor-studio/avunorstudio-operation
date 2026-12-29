import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Pencil, Plus, Trash2 } from 'lucide-react';
import type {
  ClientDTO,
  CurrencyCode,
  ProjectDTO,
  RenewalCategory,
  RenewalDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import {
  daysUntil,
  formatDate,
  formatPaise,
  paiseToRupeesInput,
  rupeesToPaise,
  toDateInputValue,
  todayInputValue,
} from '../lib/format';
import {
  AccessDenied,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from '../components/Ui';

interface RenewalForm {
  name: string;
  category: RenewalCategory;
  provider: string;
  identifier: string;
  clientId: string;
  projectId: string;
  costRupees: string;
  chargeRupees: string;
  currency: CurrencyCode;
  billingCycleMonths: string;
  renewsAt: string;
  ownerResponsible: 'studio' | 'client';
  autoRenew: boolean;
  notes: string;
}

const EMPTY_FORM: RenewalForm = {
  name: '',
  category: 'domain',
  provider: '',
  identifier: '',
  clientId: '',
  projectId: '',
  costRupees: '',
  chargeRupees: '',
  currency: 'INR',
  billingCycleMonths: '12',
  renewsAt: todayInputValue(),
  ownerResponsible: 'studio',
  autoRenew: false,
  notes: '',
};

export function RenewalsPage() {
  const { can, canAny } = usePermissions();
  const canView = can('renewals.view');
  const canManage = can('renewals.manage');

  const [renewals, setRenewals] = useState<RenewalDTO[]>([]);
  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RenewalDTO | null>(null);
  const [form, setForm] = useState<RenewalForm>(EMPTY_FORM);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [renRes, clientRes, projRes] = await Promise.all([
        apiFetch<RenewalDTO[] | Record<string, unknown>>('/api/v1/renewals'),
        can('clients.view')
          ? apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients')
          : Promise.resolve<ClientDTO[]>([]),
        canAny(['projects.view_all', 'projects.view_assigned'])
          ? apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects')
          : Promise.resolve<ProjectDTO[]>([]),
      ]);
      setRenewals(extractList<RenewalDTO>(renRes, 'renewals'));
      setClients(extractList<ClientDTO>(clientRes, 'clients'));
      setProjects(extractList<ProjectDTO>(projRes, 'projects'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load renewals.');
    } finally {
      setLoading(false);
    }
  }, [can, canAny]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const sorted = useMemo(
    () =>
      [...renewals].sort(
        (a, b) => new Date(a.renewsAt).getTime() - new Date(b.renewsAt).getTime(),
      ),
    [renewals],
  );

  if (!canView) {
    return <AccessDenied permission="renewals.view" />;
  }

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (ren: RenewalDTO) => {
    setEditing(ren);
    setForm({
      name: ren.name,
      category: ren.category,
      provider: ren.provider ?? '',
      identifier: ren.identifier ?? '',
      clientId: ren.clientId ?? '',
      projectId: ren.projectId ?? '',
      costRupees: paiseToRupeesInput(ren.costPaise),
      chargeRupees: paiseToRupeesInput(ren.chargePaise),
      currency: ren.currency,
      billingCycleMonths: String(ren.billingCycleMonths),
      renewsAt: toDateInputValue(ren.renewsAt),
      ownerResponsible: ren.ownerResponsible,
      autoRenew: ren.autoRenew,
      notes: ren.notes ?? '',
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim() || !form.renewsAt) return;
    setSaving(true);
    setError(null);
    const payload = {
      name: form.name.trim(),
      category: form.category,
      provider: form.provider.trim() || null,
      identifier: form.identifier.trim() || null,
      clientId: form.clientId || null,
      projectId: form.projectId || null,
      costPaise: rupeesToPaise(form.costRupees),
      chargePaise: form.chargeRupees ? rupeesToPaise(form.chargeRupees) : null,
      currency: form.currency,
      billingCycleMonths: Number.parseInt(form.billingCycleMonths, 10) || 12,
      renewsAt: form.renewsAt,
      ownerResponsible: form.ownerResponsible,
      autoRenew: form.autoRenew,
      notes: form.notes.trim() || null,
    };
    try {
      if (editing) {
        await apiFetch(`/api/v1/renewals/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/v1/renewals', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save renewal.');
    } finally {
      setSaving(false);
    }
  };

  const handleMarkRenewed = async (ren: RenewalDTO) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/renewals/${ren.id}/mark-renewed`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark renewed.');
    }
  };

  const handleDelete = async (ren: RenewalDTO) => {
    if (!window.confirm(`Delete renewal "${ren.name}"?`)) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/renewals/${ren.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete renewal.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Renewals & Assets"
        description="Track client domains, hosting, SSL certificates, SaaS seats, and email suites."
        actions={
          canManage ? (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" />
              Add Renewal
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading renewals…</div>
        ) : sorted.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No renewals tracked"
              description="Add domains, hosting, or SaaS subscriptions to get alerted before expiry."
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-[#E5E5E0] md:hidden">
              {sorted.map((ren) => {
                const left = daysUntil(ren.renewsAt);
                const urgency =
                  left < 0
                    ? { label: 'Overdue', tone: 'crimson' as const }
                    : left <= 14
                      ? { label: `Due in ${left}d`, tone: 'amber' as const }
                      : { label: 'Healthy', tone: 'emerald' as const };
                return (
                  <article key={ren.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-semibold text-[#111827]">
                          {ren.name}
                        </p>
                        <p className="mt-0.5 break-words text-xs text-[#52525B]">
                          {ren.provider ?? '—'}
                          {ren.identifier ? ` · ${ren.identifier}` : ''}
                        </p>
                      </div>
                      <div className="shrink-0">
                        <Badge tone={urgency.tone} className="tabular-nums">
                          {urgency.label}
                        </Badge>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge className="capitalize">{ren.category}</Badge>
                      <Badge tone="neutral" className="capitalize">
                        {ren.ownerResponsible} pays
                      </Badge>
                      {ren.autoRenew ? <Badge tone="blue">Auto-renew</Badge> : null}
                    </div>

                    <div className="grid grid-cols-2 gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Client / Project
                        </p>
                        <p className="mt-0.5 break-words font-medium text-[#111827]">
                          {ren.clientName ?? 'Studio internal'}
                        </p>
                        {ren.projectName ? (
                          <p className="break-words text-[11px] text-[#52525B]">
                            {ren.projectName}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Renews
                        </p>
                        <p className="mt-0.5 font-medium tabular-nums text-[#111827]">
                          {formatDate(ren.renewsAt)}
                        </p>
                        <p className="text-[11px] text-[#52525B]">{ren.billingCycleMonths}m cycle</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Cost
                        </p>
                        <p className="mt-0.5 text-sm font-semibold tabular-nums text-[#111827]">
                          {formatPaise(ren.costPaise, ren.currency)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Client Charge
                        </p>
                        <p className="mt-0.5 text-sm font-semibold tabular-nums text-[#111827]">
                          {ren.chargePaise != null
                            ? formatPaise(ren.chargePaise, ren.currency)
                            : '—'}
                        </p>
                      </div>
                    </div>

                    {canManage ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => void handleMarkRenewed(ren)}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#059669]" />
                          Mark Renewed
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => openEdit(ren)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDelete(ren)}
                          className="h-9 px-3 text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </Button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>

            {/* Desktop & Tablet Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Asset</th>
                    <th className="px-5 py-2.5">Category</th>
                    <th className="px-5 py-2.5">Client / Owner</th>
                    <th className="px-5 py-2.5">Renews</th>
                    <th className="px-5 py-2.5">Urgency</th>
                    <th className="px-5 py-2.5 text-right">Cost</th>
                    <th className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {sorted.map((ren) => {
                    const left = daysUntil(ren.renewsAt);
                    const urgency =
                      left < 0
                        ? { label: 'Overdue', tone: 'crimson' as const }
                        : left <= 14
                          ? { label: `Due in ${left}d`, tone: 'amber' as const }
                          : { label: 'Healthy', tone: 'emerald' as const };
                    return (
                      <tr key={ren.id} className="hover:bg-[#FAFAF8]">
                        <td className="px-5 py-3">
                          <p className="font-medium text-[#111827]">{ren.name}</p>
                          <p className="text-xs text-[#52525B]">
                            {ren.provider ?? '—'}
                            {ren.identifier ? ` · ${ren.identifier}` : ''}
                          </p>
                        </td>
                        <td className="px-5 py-3">
                          <Badge className="capitalize">{ren.category}</Badge>
                        </td>
                        <td className="px-5 py-3 text-xs text-[#52525B]">
                          <p className="text-[#111827]">{ren.clientName ?? 'Studio internal'}</p>
                          <p className="capitalize">{ren.ownerResponsible} pays</p>
                        </td>
                        <td className="px-5 py-3 text-xs tabular-nums text-[#3F3F46]">
                          {formatDate(ren.renewsAt)}
                          <p className="text-[#71717A]">{ren.billingCycleMonths}m cycle</p>
                        </td>
                        <td className="px-5 py-3">
                          <Badge tone={urgency.tone} className="tabular-nums">
                            {urgency.label}
                          </Badge>
                        </td>
                        <td className="px-5 py-3 text-right font-medium tabular-nums text-[#111827]">
                          {formatPaise(ren.costPaise, ren.currency)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {canManage ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void handleMarkRenewed(ren)}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5 text-[#059669]" />
                                Mark Renewed
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => openEdit(ren)}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void handleDelete(ren)}
                                className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Renewal' : 'Add Renewal'}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={saving || !form.name.trim() || !form.renewsAt}
              onClick={() => void handleSave()}
            >
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Renewal'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Input
              label="Asset Name"
              required
              placeholder="e.g. avunorstudio.com"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <Select
            label="Category"
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value as RenewalCategory })}
          >
            <option value="domain">Domain</option>
            <option value="hosting">Hosting</option>
            <option value="ssl">SSL</option>
            <option value="saas">SaaS</option>
            <option value="email">Email</option>
            <option value="license">License</option>
            <option value="other">Other</option>
          </Select>
          <Input
            label="Provider"
            placeholder="Cloudflare, GoDaddy, AWS…"
            value={form.provider}
            onChange={(e) => setForm({ ...form, provider: e.target.value })}
          />
          <Select
            label="Client (optional)"
            value={form.clientId}
            onChange={(e) => setForm({ ...form, clientId: e.target.value })}
          >
            <option value="">Studio internal</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select
            label="Project (optional)"
            value={form.projectId}
            onChange={(e) => setForm({ ...form, projectId: e.target.value })}
          >
            <option value="">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Input
            label="Cost (major units)"
            type="number"
            value={form.costRupees}
            onChange={(e) => setForm({ ...form, costRupees: e.target.value })}
          />
          <Input
            label="Client Charge (optional)"
            type="number"
            value={form.chargeRupees}
            onChange={(e) => setForm({ ...form, chargeRupees: e.target.value })}
          />
          <Input
            label="Renewal Date"
            type="date"
            required
            value={form.renewsAt}
            onChange={(e) => setForm({ ...form, renewsAt: e.target.value })}
          />
          <Select
            label="Billing Cycle"
            value={form.billingCycleMonths}
            onChange={(e) => setForm({ ...form, billingCycleMonths: e.target.value })}
          >
            <option value="1">Monthly (1m)</option>
            <option value="3">Quarterly (3m)</option>
            <option value="6">Half-yearly (6m)</option>
            <option value="12">Yearly (12m)</option>
            <option value="24">2 Years (24m)</option>
            <option value="36">3 Years (36m)</option>
          </Select>
          <Select
            label="Responsible Party"
            value={form.ownerResponsible}
            onChange={(e) =>
              setForm({
                ...form,
                ownerResponsible: e.target.value as 'studio' | 'client',
              })
            }
          >
            <option value="studio">Studio</option>
            <option value="client">Client</option>
          </Select>
          <Select
            label="Currency"
            value={form.currency}
            onChange={(e) => setForm({ ...form, currency: e.target.value as CurrencyCode })}
          >
            <option value="INR">INR (₹)</option>
            <option value="USD">USD ($)</option>
            <option value="EUR">EUR (€)</option>
            <option value="GBP">GBP (£)</option>
          </Select>
          <div className="sm:col-span-2">
            <label className="inline-flex items-center gap-2 text-xs text-[#27272A]">
              <input
                type="checkbox"
                checked={form.autoRenew}
                onChange={(e) => setForm({ ...form, autoRenew: e.target.checked })}
              />
              Auto-renew enabled with provider
            </label>
          </div>
          <div className="sm:col-span-2">
            <Textarea
              label="Notes"
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
