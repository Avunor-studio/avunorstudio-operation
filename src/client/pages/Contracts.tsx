import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, Copy, Download, ExternalLink, Loader2, Plus, Send } from 'lucide-react';
import type {
  ClientDTO,
  ContractDTO,
  CurrencyCode,
  ProjectDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, downloadBlob, extractList } from '../lib/api';
import {
  formatDate,
  formatDateTime,
  formatPaise,
  rupeesToPaise,
  todayInputValue,
} from '../lib/format';
import {
  AccessDenied,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusPill,
  Textarea,
} from '../components/Ui';

const STUDIO_CONTRACT_TEMPLATE = `1. Scope of Work
Avunor Studio agrees to design, develop, and deliver the digital product described in the attached project proposal, including responsive UI implementation, quality assurance, and deployment handoff.

2. Timeline & Client Responsibilities
Work commences upon receipt of the initial advance payment and required brand assets/copy from the Client. Timelines may shift if feedback or approvals exceed 3 business days.

3. Fees & Payment Schedule
All fees are billed in INR plus applicable GST (18%). Invoices are due within 14 calendar days of issue via UPI or NEFT/IMPS.

4. Revisions & Change Requests
Two rounds of consolidated revisions are included per milestone. Out-of-scope additions will be quoted separately via written change order.

5. Intellectual Property
Upon receipt of full and final payment, all final deliverable rights transfer to the Client. Avunor Studio retains the right to showcase completed work in its portfolio unless mutually restricted in writing.

6. Confidentiality & Termination
Both parties agree to maintain confidentiality of non-public business information. Either party may terminate with 14 days' written notice; completed milestones remain payable.`;

export function ContractsPage() {
  const { can, canAny } = usePermissions();
  const canView = can('contracts.view');
  const canManage = can('contracts.manage');

  const [contracts, setContracts] = useState<ContractDTO[]>([]);
  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    clientId: '',
    projectId: '',
    title: '',
    valueRupees: '',
    currency: 'INR' as CurrencyCode,
    effectiveDate: todayInputValue(),
    expiresAt: '',
    bodyMarkdown: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, clRes, pRes] = await Promise.all([
        apiFetch<ContractDTO[] | Record<string, unknown>>('/api/v1/contracts'),
        can('clients.view')
          ? apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients')
          : Promise.resolve<ClientDTO[]>([]),
        canAny(['projects.view_all', 'projects.view_assigned'])
          ? apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects')
          : Promise.resolve<ProjectDTO[]>([]),
      ]);
      setContracts(extractList<ContractDTO>(cRes, 'contracts'));
      setClients(extractList<ClientDTO>(clRes, 'clients'));
      setProjects(extractList<ProjectDTO>(pRes, 'projects'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load contracts.');
    } finally {
      setLoading(false);
    }
  }, [can, canAny]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  if (!canView) {
    return <AccessDenied permission="contracts.view" />;
  }

  const openCreate = () => {
    setForm({
      clientId: clients[0]?.id ?? '',
      projectId: '',
      title: 'Website Design & Development Agreement',
      valueRupees: '',
      currency: 'INR',
      effectiveDate: todayInputValue(),
      expiresAt: '',
      bodyMarkdown: STUDIO_CONTRACT_TEMPLATE,
    });
    setModalOpen(true);
  };

  const handleCreate = async () => {
    if (!form.clientId || !form.title.trim() || !form.bodyMarkdown.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/v1/contracts', {
        method: 'POST',
        body: JSON.stringify({
          clientId: form.clientId,
          projectId: form.projectId || null,
          title: form.title.trim(),
          bodyMarkdown: form.bodyMarkdown,
          valuePaise: form.valueRupees ? rupeesToPaise(form.valueRupees) : null,
          currency: form.currency,
          effectiveDate: form.effectiveDate || null,
          expiresAt: form.expiresAt || null,
        }),
      });
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create contract.');
    } finally {
      setSaving(false);
    }
  };

  const handleSend = async (contract: ContractDTO) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/contracts/${contract.id}/send`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send contract.');
    }
  };

  const handleVoid = async (contract: ContractDTO) => {
    if (!window.confirm(`Void contract ${contract.contractNumber}? Clients will no longer be able to sign it.`)) {
      return;
    }
    setError(null);
    try {
      await apiFetch(`/api/v1/contracts/${contract.id}/void`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to void contract.');
    }
  };

  const handleCopySignLink = async (contract: ContractDTO) => {
    const url = `${window.location.origin}/contract/${contract.shareToken}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(contract.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      window.prompt('Copy signing link:', url);
    }
  };

  const handleDownloadPdf = async (doc: ContractDTO) => {
    setError(null);
    setDownloadingId(doc.id);
    try {
      await downloadBlob(
        `/api/v1/contracts/${doc.id}/pdf?download=1`,
        `${doc.contractNumber}.pdf`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed.');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Contracts"
        description="Draft agreements, share e-sign links, and audit signed copies."
        actions={
          canManage ? (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" />
              New Contract
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading contracts…</div>
        ) : contracts.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No contracts yet"
              description="Draft an Avunor Studio agreement and send a public e-sign link."
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-[#E5E5E0] md:hidden">
              {contracts.map((contract) => (
                <article key={contract.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[#111827]">
                        {contract.title}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-[#71717A]">
                        {contract.contractNumber}
                        {contract.effectiveDate
                          ? ` · ${formatDate(contract.effectiveDate)}`
                          : ''}
                      </p>
                    </div>
                    <div className="shrink-0">
                      <StatusPill status={contract.status} />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                        Client
                      </p>
                      <p className="mt-0.5 break-words font-medium text-[#111827]">
                        {contract.clientName ?? '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                        Value
                      </p>
                      <p className="mt-0.5 text-sm font-semibold tabular-nums text-[#111827]">
                        {contract.valuePaise != null
                          ? formatPaise(contract.valuePaise, contract.currency)
                          : '—'}
                      </p>
                    </div>
                  </div>

                  {contract.signedByName ? (
                    <div className="rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-xs text-[#065F46]">
                      <p className="font-semibold">Signed by {contract.signedByName}</p>
                      <p className="mt-0.5 tabular-nums">{formatDateTime(contract.signedAt)}</p>
                      {contract.signatureIp ? (
                        <p className="mt-0.5 break-all font-mono text-[10px] text-[#047857]">
                          IP: {contract.signatureIp}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-[#71717A]">Awaiting signature</p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {contract.status === 'draft' && canManage ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 px-3"
                        onClick={() => void handleSend(contract)}
                      >
                        <Send className="h-3.5 w-3.5" />
                        Send
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-9 px-3"
                      disabled={downloadingId === contract.id}
                      onClick={() => void handleDownloadPdf(contract)}
                    >
                      {downloadingId === contract.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {downloadingId === contract.id ? 'Downloading…' : 'Download PDF'}
                    </Button>
                    <a
                      href={`/contract/${contract.shareToken}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-[7px] border border-[#D4D4CE] bg-white px-3 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F4F4F1]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      View
                    </a>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-9 px-3"
                      onClick={() => void handleCopySignLink(contract)}
                      title="Copy sign link"
                    >
                      {copiedId === contract.id ? (
                        <Check className="h-3.5 w-3.5 text-[#059669]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedId === contract.id ? 'Copied' : 'Copy Link'}
                    </Button>
                    {canManage && contract.status !== 'void' && contract.status !== 'signed' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleVoid(contract)}
                        aria-label={`Void contract ${contract.contractNumber}`}
                        className="h-9 px-3 text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        Void
                      </Button>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>

            {/* Desktop & Tablet Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Contract</th>
                    <th className="px-5 py-2.5">Client</th>
                    <th className="px-5 py-2.5">Status</th>
                    <th className="px-5 py-2.5">Value</th>
                    <th className="px-5 py-2.5">Signature Audit</th>
                    <th className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {contracts.map((contract) => (
                    <tr key={contract.id} className="hover:bg-[#FAFAF8]">
                      <td className="px-5 py-3">
                        <p className="font-medium text-[#111827]">{contract.title}</p>
                        <p className="font-mono text-[11px] text-[#71717A]">
                          {contract.contractNumber}
                          {contract.effectiveDate
                            ? ` · ${formatDate(contract.effectiveDate)}`
                            : ''}
                        </p>
                      </td>
                      <td className="px-5 py-3 text-[#3F3F46]">{contract.clientName ?? '—'}</td>
                      <td className="px-5 py-3">
                        <StatusPill status={contract.status} />
                      </td>
                      <td className="px-5 py-3 font-medium tabular-nums text-[#111827]">
                        {contract.valuePaise != null
                          ? formatPaise(contract.valuePaise, contract.currency)
                          : '—'}
                      </td>
                      <td className="px-5 py-3 text-xs text-[#52525B]">
                        {contract.signedByName ? (
                          <div>
                            <p className="font-medium text-[#065F46]">{contract.signedByName}</p>
                            <p className="tabular-nums">{formatDateTime(contract.signedAt)}</p>
                            {contract.signatureIp ? (
                              <p className="font-mono text-[10px] text-[#71717A]">
                                IP: {contract.signatureIp}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-[#A1A1AA]">Awaiting signature</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          {contract.status === 'draft' && canManage ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleSend(contract)}
                            >
                              <Send className="h-3.5 w-3.5" />
                              Send
                            </Button>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCopySignLink(contract)}
                            title="Copy sign link"
                          >
                            {copiedId === contract.id ? (
                              <Check className="h-3.5 w-3.5 text-[#059669]" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </Button>
                          <a
                            href={`/contract/${contract.shareToken}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F4F4F1]"
                            title="Open public contract page"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            View
                          </a>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={downloadingId === contract.id}
                            onClick={() => void handleDownloadPdf(contract)}
                            title="Download PDF"
                          >
                            {downloadingId === contract.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            {downloadingId === contract.id ? 'Downloading…' : 'Download PDF'}
                          </Button>
                          {canManage && contract.status !== 'void' && contract.status !== 'signed' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleVoid(contract)}
                              title="Void contract"
                              aria-label={`Void contract ${contract.contractNumber}`}
                              className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            >
                              <Ban className="h-3.5 w-3.5" />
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

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="New Contract"
        description="Prefilled with the standard Avunor Studio website & creative agreement template."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={saving || !form.clientId || !form.title.trim()}
              onClick={() => void handleCreate()}
            >
              {saving ? 'Creating…' : 'Create Contract'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label="Client"
              required
              value={form.clientId}
              onChange={(e) => setForm({ ...form, clientId: e.target.value })}
            >
              <option value="">Select client…</option>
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
          </div>
          <Input
            label="Agreement Title"
            required
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              label="Contract Value (major)"
              type="number"
              value={form.valueRupees}
              onChange={(e) => setForm({ ...form, valueRupees: e.target.value })}
            />
            <Input
              label="Effective Date"
              type="date"
              value={form.effectiveDate}
              onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })}
            />
            <Input
              label="Expires At"
              type="date"
              value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#27272A]">Agreement Terms</span>
            <button
              type="button"
              onClick={() => setForm({ ...form, bodyMarkdown: STUDIO_CONTRACT_TEMPLATE })}
              className="text-xs font-medium text-[#111827] underline"
            >
              Reset to studio template
            </button>
          </div>
          <Textarea
            rows={10}
            value={form.bodyMarkdown}
            onChange={(e) => setForm({ ...form, bodyMarkdown: e.target.value })}
            className="font-mono text-xs leading-relaxed"
          />
        </div>
      </Modal>
    </div>
  );
}
