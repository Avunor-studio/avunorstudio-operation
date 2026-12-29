import { useCallback, useEffect, useMemo, useState } from 'react';
import { EyeOff, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { ClientDTO, CurrencyCode } from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import { formatDate, formatPaise, INDIAN_STATE_CODES } from '../lib/format';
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

interface ClientFormState {
  name: string;
  companyName: string;
  email: string;
  phone: string;
  whatsapp: string;
  billingAddress: string;
  gstin: string;
  pan: string;
  stateCode: string;
  currency: CurrencyCode;
  notes: string;
}

const EMPTY_FORM: ClientFormState = {
  name: '',
  companyName: '',
  email: '',
  phone: '',
  whatsapp: '',
  billingAddress: '',
  gstin: '',
  pan: '',
  stateCode: '27',
  currency: 'INR',
  notes: '',
};

export function ClientsPage() {
  const { can } = usePermissions();
  const canView = can('clients.view');
  const canContacts = can('clients.view_contacts');
  const canCreate = can('clients.create');
  const canEdit = can('clients.edit');
  const canDelete = can('clients.delete');

  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ClientDTO | null>(null);
  const [form, setForm] = useState<ClientFormState>(EMPTY_FORM);
  const [detailClient, setDetailClient] = useState<ClientDTO | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients');
      setClients(extractList<ClientDTO>(res, 'clients'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clients.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter((c) =>
      [c.name, c.companyName, c.email, c.gstin]
        .filter(Boolean)
        .some((v) => v?.toLowerCase().includes(q)),
    );
  }, [clients, search]);

  useEffect(() => {
    if (!detailClient) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [detailClient]);

  if (!canView) {
    return <AccessDenied permission="clients.view" />;
  }

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (client: ClientDTO) => {
    setEditing(client);
    setForm({
      name: client.name,
      companyName: client.companyName ?? '',
      email: client.email ?? '',
      phone: client.phone ?? '',
      whatsapp: client.whatsapp ?? '',
      billingAddress: client.billingAddress ?? '',
      gstin: client.gstin ?? '',
      pan: client.pan ?? '',
      stateCode: client.stateCode ?? '',
      currency: client.currency,
      notes: client.notes ?? '',
    });
    setModalOpen(true);
  };

  const handleSubmit = async () => {
    if (!form.name.trim()) return;
    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      companyName: form.companyName.trim() || null,
      gstin: form.gstin.trim().toUpperCase() || null,
      pan: form.pan.trim().toUpperCase() || null,
      stateCode: form.stateCode || null,
      currency: form.currency,
      notes: form.notes.trim() || null,
    };
    if (!editing || canContacts) {
      payload.email = form.email.trim() || null;
      payload.phone = form.phone.trim() || null;
      payload.whatsapp = form.whatsapp.trim() || null;
      payload.billingAddress = form.billingAddress.trim() || null;
    }
    try {
      if (editing) {
        await apiFetch(`/api/v1/clients/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/v1/clients', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save client.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (client: ClientDTO) => {
    if (
      !window.confirm(
        `Delete client "${client.name}"? If linked invoices or contracts exist, the client will be archived instead.`,
      )
    )
      return;
    setError(null);
    try {
      await apiFetch(`/api/v1/clients/${client.id}`, { method: 'DELETE' });
      if (detailClient?.id === client.id) setDetailClient(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete client.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Clients"
        description="Accounts, GST billing details, and contact directory."
        actions={
          canCreate ? (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" />
              New Client
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#A1A1AA] sm:top-2.5" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search clients, company, GSTIN…"
            className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white pl-9 pr-3 text-base text-[#111827] placeholder:text-[#A1A1AA] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
          />
        </div>
        {!canContacts ? (
          <Badge tone="amber" className="w-fit">
            <EyeOff className="h-3 w-3" />
            Contacts hidden by role
          </Badge>
        ) : null}
      </div>

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading clients…</div>
        ) : filtered.length === 0 ? (
          <div className="p-4 sm:p-6">
            <EmptyState
              title="No clients found"
              description={
                search
                  ? 'Try adjusting your search query.'
                  : 'Create your first studio client to start tracking projects and billing.'
              }
              action={
                canCreate && !search ? (
                  <Button size="sm" onClick={openCreate}>
                    <Plus className="h-3.5 w-3.5" />
                    Add Client
                  </Button>
                ) : null
              }
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-[#E5E5E0] md:hidden">
              {filtered.map((client) => (
                <div key={client.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[#111827]">
                        {client.name}
                      </p>
                      {client.companyName ? (
                        <p className="break-words text-xs text-[#52525B]">{client.companyName}</p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                      {client.isArchived ? <Badge tone="neutral">Archived</Badge> : null}
                      <Badge>{client.currency}</Badge>
                    </div>
                  </div>

                  <dl className="grid grid-cols-1 gap-1.5 text-xs">
                    <div className="flex items-start justify-between gap-3">
                      <dt className="shrink-0 text-[#71717A]">Contact</dt>
                      <dd className="min-w-0 break-all text-right text-[#3F3F46]">
                        {canContacts ? (
                          <span>
                            {client.email ?? '—'}
                            {client.phone || client.whatsapp ? (
                              <span className="block tabular-nums text-[#52525B]">
                                {client.phone ?? client.whatsapp}
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 italic text-[#A1A1AA]">
                            <EyeOff className="h-3 w-3" />
                            Hidden by role
                          </span>
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="shrink-0 text-[#71717A]">GSTIN</dt>
                      <dd className="min-w-0 break-all font-mono text-right text-[#3F3F46]">
                        {client.gstin ?? '—'}
                        {client.stateCode ? (
                          <span className="ml-1 text-[#71717A]">({client.stateCode})</span>
                        ) : null}
                      </dd>
                    </div>
                    {client.totalBilledPaise != null ? (
                      <div className="flex items-center justify-between gap-3">
                        <dt className="shrink-0 text-[#71717A]">Billed</dt>
                        <dd className="font-semibold tabular-nums text-[#111827]">
                          {formatPaise(client.totalBilledPaise, client.currency)}
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      onClick={() => setDetailClient(client)}
                    >
                      View
                    </Button>
                    {canEdit ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => openEdit(client)}
                        aria-label={`Edit ${client.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleDelete(client)}
                        aria-label={`Delete ${client.name}`}
                        className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Client</th>
                    <th className="px-5 py-2.5">Contact</th>
                    <th className="px-5 py-2.5">GSTIN / State</th>
                    <th className="px-5 py-2.5">Currency</th>
                    <th className="px-5 py-2.5 text-right">Billed</th>
                    <th className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {filtered.map((client) => (
                    <tr
                      key={client.id}
                      className="cursor-pointer hover:bg-[#FAFAF8]"
                      onClick={() => setDetailClient(client)}
                    >
                      <td className="px-5 py-3">
                        <p className="font-medium text-[#111827]">{client.name}</p>
                        {client.companyName ? (
                          <p className="text-xs text-[#52525B]">{client.companyName}</p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 text-xs text-[#52525B]">
                        {canContacts ? (
                          <>
                            <p>{client.email ?? '—'}</p>
                            <p className="tabular-nums">{client.phone ?? client.whatsapp ?? ''}</p>
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 italic text-[#A1A1AA]">
                            <EyeOff className="h-3 w-3" />
                            Hidden by role
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-[#3F3F46]">
                        {client.gstin ?? '—'}
                        {client.stateCode ? (
                          <span className="ml-1.5 text-[#71717A]">({client.stateCode})</span>
                        ) : null}
                      </td>
                      <td className="px-5 py-3">
                        <Badge>{client.currency}</Badge>
                      </td>
                      <td className="px-5 py-3 text-right font-medium text-[#111827] tabular-nums">
                        {client.totalBilledPaise != null
                          ? formatPaise(client.totalBilledPaise, client.currency)
                          : '—'}
                      </td>
                      <td
                        className="px-5 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          {canEdit ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEdit(client)}
                              aria-label={`Edit ${client.name}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                          {canDelete ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDelete(client)}
                              aria-label={`Delete ${client.name}`}
                              className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      {/* Client Detail Drawer */}
      {detailClient ? (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-[#111827]/20"
            onClick={() => setDetailClient(null)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex h-[100dvh] w-full flex-col border-l border-[#E5E5E0] bg-white shadow-xl sm:max-w-lg">
            <div className="flex items-start justify-between gap-3 border-b border-[#E5E5E0] px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="min-w-0">
                <h2 className="studio-heading break-words text-base font-semibold text-[#111827]">
                  {detailClient.name}
                </h2>
                <p className="text-xs text-[#52525B]">{detailClient.companyName ?? 'Individual'}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailClient(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] sm:h-7 sm:w-7"
                aria-label="Close client detail"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm sm:px-5">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] uppercase text-[#71717A]">Total Billed</p>
                  <p className="mt-1 font-semibold tabular-nums text-[#111827]">
                    {formatPaise(detailClient.totalBilledPaise ?? 0, detailClient.currency)}
                  </p>
                </div>
                <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] uppercase text-[#71717A]">Outstanding</p>
                  <p className="mt-1 font-semibold tabular-nums text-[#D97706]">
                    {formatPaise(detailClient.outstandingPaise ?? 0, detailClient.currency)}
                  </p>
                </div>
              </div>

              <div className="space-y-2 border-t border-[#E5E5E0] pt-3">
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Contact Info
                </p>
                {canContacts ? (
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#71717A]">Email</dt>
                      <dd className="text-[#111827]">{detailClient.email ?? '—'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#71717A]">Phone</dt>
                      <dd className="tabular-nums text-[#111827]">{detailClient.phone ?? '—'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#71717A]">WhatsApp</dt>
                      <dd className="tabular-nums text-[#111827]">
                        {detailClient.whatsapp ?? '—'}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <p className="text-xs italic text-[#71717A]">Hidden by role permission.</p>
                )}
              </div>

              <div className="space-y-2 border-t border-[#E5E5E0] pt-3">
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Tax &amp; Billing
                </p>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#71717A]">GSTIN</dt>
                    <dd className="font-mono text-[#111827]">{detailClient.gstin ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#71717A]">PAN</dt>
                    <dd className="font-mono text-[#111827]">{detailClient.pan ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#71717A]">State Code</dt>
                    <dd className="tabular-nums text-[#111827]">
                      {detailClient.stateCode ?? '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#71717A]">Created</dt>
                    <dd className="tabular-nums text-[#111827]">
                      {formatDate(detailClient.createdAt)}
                    </dd>
                  </div>
                </dl>
                {detailClient.billingAddress ? (
                  <p className="mt-2 whitespace-pre-line rounded-[7px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5 text-xs text-[#3F3F46]">
                    {detailClient.billingAddress}
                  </p>
                ) : null}
              </div>

              {detailClient.notes ? (
                <div className="space-y-1 border-t border-[#E5E5E0] pt-3">
                  <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                    Notes
                  </p>
                  <p className="whitespace-pre-line text-xs text-[#3F3F46]">{detailClient.notes}</p>
                </div>
              ) : null}
            </div>
            {canEdit ? (
              <div className="pb-safe flex justify-end gap-2 border-t border-[#E5E5E0] bg-[#FAFAF8] px-4 pt-3 sm:px-5 sm:py-3">
                <Button
                  size="sm"
                  onClick={() => {
                    const target = detailClient;
                    setDetailClient(null);
                    openEdit(target);
                  }}
                >
                  Edit Client
                </Button>
              </div>
            ) : null}
          </aside>
        </div>
      ) : null}

      {/* Create / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Client' : 'New Client'}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={saving || !form.name.trim()}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Client'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Client Name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <Input
            label="Company Name"
            value={form.companyName}
            onChange={(e) => setForm({ ...form, companyName: e.target.value })}
          />
          <Input
            label="Email"
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
          <Input
            label="Phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
          <Input
            label="WhatsApp"
            placeholder="+91..."
            value={form.whatsapp}
            onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
          />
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
          <Input
            label="GSTIN (optional)"
            placeholder="27AABCU9603R1ZM"
            value={form.gstin}
            onChange={(e) => setForm({ ...form, gstin: e.target.value })}
          />
          <Input
            label="PAN (optional)"
            placeholder="AABCU9603R"
            value={form.pan}
            onChange={(e) => setForm({ ...form, pan: e.target.value })}
          />
          <Select
            label="State Code (optional)"
            value={form.stateCode}
            onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
          >
            <option value="">Select state…</option>
            {INDIAN_STATE_CODES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name}
              </option>
            ))}
          </Select>
          <div className="sm:col-span-2">
            <Textarea
              label="Billing Address"
              rows={2}
              value={form.billingAddress}
              onChange={(e) => setForm({ ...form, billingAddress: e.target.value })}
            />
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
