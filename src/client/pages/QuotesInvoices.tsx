import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  IndianRupee,
  Loader2,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  ClientDTO,
  CurrencyCode,
  DocumentDTO,
  DocumentType,
  PaymentMethod,
  ProjectDTO,
  StudioSettingsDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, downloadBlob, extractList } from '../lib/api';
import {
  formatDate,
  formatPaise,
  rupeesToPaise,
  todayInputValue,
} from '../lib/format';
import {
  AccessDenied,
  Button,
  Card,
  cn,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusPill,
  Textarea,
} from '../components/Ui';

interface LineItemDraft {
  id: string;
  description: string;
  hsnSac: string;
  quantity: string;
  unit: string;
  unitPriceRupees: string;
  taxRatePct: string;
}

function makeLineItem(defaultTaxRatePct = '0'): LineItemDraft {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    description: '',
    hsnSac: '998314',
    quantity: '1',
    unit: 'service',
    unitPriceRupees: '',
    taxRatePct: defaultTaxRatePct,
  };
}

export function QuotesInvoicesPage() {
  const { can, canAny } = usePermissions();
  const canQuotesView = can('quotes.view');
  const canQuotesManage = can('quotes.manage');
  const canInvoicesView = can('invoices.view');
  const canInvoicesManage = can('invoices.manage');
  const canRecordPayments = can('payments.record');

  const [activeTab, setActiveTab] = useState<DocumentType>(
    canInvoicesView ? 'invoice' : 'quote',
  );
  const [statusFilter, setStatusFilter] = useState('all');
  const [documents, setDocuments] = useState<DocumentDTO[]>([]);
  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [defaultTaxRatePct, setDefaultTaxRatePct] = useState('0');

  const [createOpen, setCreateOpen] = useState(false);
  const [docForm, setDocForm] = useState({
    type: 'invoice' as DocumentType,
    clientId: '',
    projectId: '',
    title: '',
    currency: 'INR' as CurrencyCode,
    issueDate: todayInputValue(),
    dueDate: '',
    validUntil: '',
    isInterstate: false,
    discountRupees: '0',
    notes: '',
    terms: 'Payment due within 14 days via UPI or NEFT/IMPS.',
  });
  const [lineItems, setLineItems] = useState<LineItemDraft[]>([makeLineItem()]);

  const [paymentDoc, setPaymentDoc] = useState<DocumentDTO | null>(null);
  const [paymentForm, setPaymentForm] = useState({
    amountRupees: '',
    method: 'upi' as PaymentMethod,
    reference: '',
    paidAt: todayInputValue(),
    notes: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [docsRes, clientsRes, projectsRes, settingsRes] = await Promise.all([
        apiFetch<DocumentDTO[] | Record<string, unknown>>('/api/v1/documents'),
        can('clients.view')
          ? apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients')
          : Promise.resolve<ClientDTO[]>([]),
        canAny(['projects.view_all', 'projects.view_assigned'])
          ? apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects')
          : Promise.resolve<ProjectDTO[]>([]),
        apiFetch<StudioSettingsDTO | { settings: StudioSettingsDTO }>('/api/v1/settings').catch(
          () => null,
        ),
      ]);
      setDocuments(extractList<DocumentDTO>(docsRes, 'documents'));
      setClients(extractList<ClientDTO>(clientsRes, 'clients'));
      setProjects(extractList<ProjectDTO>(projectsRes, 'projects'));
      if (settingsRes) {
        const s = 'settings' in settingsRes ? settingsRes.settings : settingsRes;
        const rateBps = s.defaultTaxRateBps ?? 0;
        const nextPct = !s.gstin && rateBps === 0 ? 0 : rateBps / 100;
        setDefaultTaxRatePct(String(nextPct));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load documents.');
    } finally {
      setLoading(false);
    }
  }, [can, canAny]);

  useEffect(() => {
    if (canQuotesView || canInvoicesView) void load();
  }, [canQuotesView, canInvoicesView, load]);

  const filtered = useMemo(() => {
    return documents.filter((doc) => {
      if (doc.type !== activeTab) return false;
      if (statusFilter !== 'all' && doc.status !== statusFilter) return false;
      return true;
    });
  }, [documents, activeTab, statusFilter]);

  const liveTotals = useMemo(() => {
    const baseLines = lineItems.map((item) => {
      const qty = Math.max(0, Number.parseFloat(item.quantity) || 0);
      const unitPaise = rupeesToPaise(item.unitPriceRupees);
      const lineSub = Math.round(qty * unitPaise);
      const taxRateBps = Math.max(0, Math.round((Number.parseFloat(item.taxRatePct) || 0) * 100));
      return { lineSub, taxRateBps };
    });
    const subtotalPaise = baseLines.reduce((acc, l) => acc + l.lineSub, 0);
    const discountPaise = Math.min(subtotalPaise, Math.max(0, rupeesToPaise(docForm.discountRupees)));

    const lineDiscounts = new Array<number>(baseLines.length).fill(0);
    if (discountPaise > 0 && subtotalPaise > 0) {
      let allocated = 0;
      let lastPositiveIndex = -1;
      for (let i = 0; i < baseLines.length; i++) {
        const line = baseLines[i];
        if (!line || line.lineSub <= 0) continue;
        const share = Math.floor((discountPaise * line.lineSub) / subtotalPaise);
        lineDiscounts[i] = share;
        allocated += share;
        lastPositiveIndex = i;
      }
      const remainder = discountPaise - allocated;
      if (remainder > 0 && lastPositiveIndex >= 0) {
        lineDiscounts[lastPositiveIndex] = (lineDiscounts[lastPositiveIndex] ?? 0) + remainder;
      }
    }

    let taxTotalPaise = 0;
    for (let i = 0; i < baseLines.length; i++) {
      const line = baseLines[i];
      if (!line) continue;
      const taxable = Math.max(0, line.lineSub - (lineDiscounts[i] ?? 0));
      taxTotalPaise += Math.round((taxable * line.taxRateBps) / 10000);
    }

    const cgstPaise = docForm.isInterstate ? 0 : Math.floor(taxTotalPaise / 2);
    const sgstPaise = docForm.isInterstate ? 0 : taxTotalPaise - cgstPaise;
    const igstPaise = docForm.isInterstate ? taxTotalPaise : 0;
    const totalPaise = subtotalPaise - discountPaise + taxTotalPaise;
    return { subtotalPaise, discountPaise, cgstPaise, sgstPaise, igstPaise, taxTotalPaise, totalPaise };
  }, [lineItems, docForm.isInterstate, docForm.discountRupees]);

  if (!canQuotesView && !canInvoicesView) {
    return <AccessDenied permission="quotes.view or invoices.view" />;
  }

  const canCreateCurrent = activeTab === 'invoice' ? canInvoicesManage : canQuotesManage;

  const openCreateModal = (type: DocumentType) => {
    setDocForm({
      type,
      clientId: clients[0]?.id ?? '',
      projectId: '',
      title: '',
      currency: 'INR',
      issueDate: todayInputValue(),
      dueDate: '',
      validUntil: '',
      isInterstate: false,
      discountRupees: '0',
      notes: '',
      terms:
        type === 'invoice'
          ? 'Payment due within 14 days via UPI or NEFT/IMPS.'
          : 'Quote valid for 30 days from date of issue.',
    });
    setLineItems([makeLineItem(defaultTaxRatePct)]);
    setCreateOpen(true);
  };

  const handleCreateDocument = async () => {
    if (!docForm.clientId || lineItems.every((l) => !l.description.trim())) return;
    setSaving(true);
    setError(null);
    const items = lineItems
      .filter((l) => l.description.trim())
      .map((l) => ({
        description: l.description.trim(),
        hsnSac: l.hsnSac.trim() || null,
        quantity: Number.parseFloat(l.quantity) || 1,
        unit: l.unit.trim() || 'service',
        unitPricePaise: rupeesToPaise(l.unitPriceRupees),
        taxRateBps: Math.round((Number.parseFloat(l.taxRatePct) || 0) * 100),
      }));
    try {
      await apiFetch('/api/v1/documents', {
        method: 'POST',
        body: JSON.stringify({
          type: docForm.type,
          clientId: docForm.clientId,
          projectId: docForm.projectId || null,
          title: docForm.title.trim() || null,
          currency: docForm.currency,
          issueDate: docForm.issueDate,
          dueDate: docForm.type === 'invoice' ? docForm.dueDate || null : null,
          validUntil: docForm.type === 'quote' ? docForm.validUntil || null : null,
          isInterstate: docForm.isInterstate,
          discountPaise: rupeesToPaise(docForm.discountRupees),
          notes: docForm.notes.trim() || null,
          terms: docForm.terms.trim() || null,
          items,
        }),
      });
      setCreateOpen(false);
      setActiveTab(docForm.type);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create document.');
    } finally {
      setSaving(false);
    }
  };

  const handleMarkSent = async (doc: DocumentDTO) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/documents/${doc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'sent' }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark document as sent.');
    }
  };

  const handleDeleteOrVoid = async (doc: DocumentDTO) => {
    const isDraft = doc.status === 'draft';
    const message = isDraft
      ? `Delete draft ${doc.docNumber}? This cannot be undone.`
      : `Void invoice ${doc.docNumber}? It will remain in history marked as void.`;
    if (!window.confirm(message)) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/documents/${doc.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isDraft
            ? 'Unable to delete draft.'
            : 'Unable to void invoice.',
      );
    }
  };

  const handleConvert = async (doc: DocumentDTO) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/documents/${doc.id}/convert`, { method: 'POST' });
      setActiveTab('invoice');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to convert quote to invoice.');
    }
  };

  const openPaymentModal = (doc: DocumentDTO) => {
    setPaymentDoc(doc);
    setPaymentForm({
      amountRupees: (doc.balanceDuePaise / 100).toFixed(2).replace(/\.00$/, ''),
      method: 'upi',
      reference: '',
      paidAt: todayInputValue(),
      notes: '',
    });
  };

  const handleRecordPayment = async () => {
    if (!paymentDoc) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/documents/${paymentDoc.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountPaise: rupeesToPaise(paymentForm.amountRupees),
          method: paymentForm.method,
          reference: paymentForm.reference.trim() || null,
          paidAt: paymentForm.paidAt,
          notes: paymentForm.notes.trim() || null,
        }),
      });
      setPaymentDoc(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record payment.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLink = async (doc: DocumentDTO) => {
    const url = `${window.location.origin}/invoice/${doc.shareToken}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(doc.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      window.prompt('Copy client link:', url);
    }
  };

  const handleDownloadPdf = async (doc: DocumentDTO) => {
    setError(null);
    setDownloadingId(doc.id);
    try {
      await downloadBlob(`/api/v1/documents/${doc.id}/pdf?download=1`, `${doc.docNumber}.pdf`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed.');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Quotes & Invoices"
        description="GST-ready invoicing with CGST/SGST/IGST splits, UPI share links, and payment tracking."
        actions={
          canCreateCurrent ? (
            <Button size="sm" onClick={() => openCreateModal(activeTab)}>
              <Plus className="h-3.5 w-3.5" />
              New {activeTab === 'invoice' ? 'Invoice' : 'Quote'}
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="mb-4 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full rounded-[7px] border border-[#E5E5E0] bg-white p-0.5 sm:inline-flex sm:w-auto">
          {canInvoicesView ? (
            <button
              type="button"
              onClick={() => setActiveTab('invoice')}
              className={cn(
                'flex-1 rounded-[5px] px-3.5 py-1.5 text-center text-xs font-medium transition-colors sm:flex-initial',
                activeTab === 'invoice' ? 'bg-[#18181B] text-white' : 'text-[#52525B] hover:text-[#111827]',
              )}
            >
              Invoices ({documents.filter((d) => d.type === 'invoice').length})
            </button>
          ) : null}
          {canQuotesView ? (
            <button
              type="button"
              onClick={() => setActiveTab('quote')}
              className={cn(
                'flex-1 rounded-[5px] px-3.5 py-1.5 text-center text-xs font-medium transition-colors sm:flex-initial',
                activeTab === 'quote' ? 'bg-[#18181B] text-white' : 'text-[#52525B] hover:text-[#111827]',
              )}
            >
              Quotes ({documents.filter((d) => d.type === 'quote').length})
            </button>
          ) : null}
        </div>

        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-9 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-xs text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-8 sm:w-auto"
        >
          <option value="all">All statuses</option>
          <option value="draft">Draft</option>
          <option value="sent">Sent</option>
          <option value="viewed">Viewed</option>
          <option value="accepted">Accepted</option>
          <option value="partially_paid">Partially Paid</option>
          <option value="paid">Paid</option>
          <option value="overdue">Overdue</option>
          <option value="void">Void</option>
        </select>
      </div>

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading documents…</div>
        ) : filtered.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={`No ${activeTab}s yet`}
              description={`Create a GST-ready ${activeTab} to share with your client.`}
            />
          </div>
        ) : (
          <>
            {/* Mobile & Tablet Card List */}
            <div className="divide-y divide-[#E5E5E0] lg:hidden">
              {filtered.map((doc) => {
                const canManageDoc =
                  (doc.type === 'invoice' && canInvoicesManage) ||
                  (doc.type === 'quote' && canQuotesManage);
                const balanceToneClass =
                  doc.balanceDuePaise > 0 && doc.status === 'overdue'
                    ? 'text-[#DC2626]'
                    : doc.balanceDuePaise > 0
                      ? 'text-[#D97706]'
                      : 'text-[#059669]';
                return (
                  <article key={doc.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-semibold text-[#111827]">
                          {doc.docNumber}
                        </p>
                        {doc.title ? (
                          <p className="mt-0.5 break-words text-sm font-medium text-[#111827]">
                            {doc.title}
                          </p>
                        ) : null}
                      </div>
                      <div className="shrink-0">
                        <StatusPill status={doc.status} />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#52525B]">
                      <span className="font-medium text-[#3F3F46]">{doc.clientName ?? '—'}</span>
                      <span aria-hidden="true" className="text-[#D4D4CE]">·</span>
                      <span className="tabular-nums">Issued {formatDate(doc.issueDate)}</span>
                      {doc.dueDate ? (
                        <>
                          <span aria-hidden="true" className="text-[#D4D4CE]">·</span>
                          <span className="tabular-nums">Due {formatDate(doc.dueDate)}</span>
                        </>
                      ) : null}
                      {doc.validUntil ? (
                        <>
                          <span aria-hidden="true" className="text-[#D4D4CE]">·</span>
                          <span className="tabular-nums">Valid {formatDate(doc.validUntil)}</span>
                        </>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-2 gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-3 py-2">
                      <div>
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Total
                        </p>
                        <p className="mt-0.5 text-sm font-semibold tabular-nums text-[#111827]">
                          {formatPaise(doc.totalPaise, doc.currency)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-[#71717A]">
                          Balance Due
                        </p>
                        <p className={cn('mt-0.5 text-sm font-semibold tabular-nums', balanceToneClass)}>
                          {formatPaise(doc.balanceDuePaise, doc.currency)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.status === 'draft' && canManageDoc ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => void handleMarkSent(doc)}
                        >
                          <Send className="h-3.5 w-3.5" />
                          Mark Sent
                        </Button>
                      ) : null}
                      {doc.type === 'quote' && canInvoicesManage ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => void handleConvert(doc)}
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" />
                          Convert
                        </Button>
                      ) : null}
                      {doc.type === 'invoice' &&
                      canRecordPayments &&
                      doc.balanceDuePaise > 0 &&
                      doc.status !== 'void' ? (
                        <Button
                          variant="success"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => openPaymentModal(doc)}
                        >
                          <IndianRupee className="h-3.5 w-3.5" />
                          Pay
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-9 px-3"
                        disabled={downloadingId === doc.id}
                        onClick={() => void handleDownloadPdf(doc)}
                      >
                        {downloadingId === doc.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {downloadingId === doc.id ? 'Downloading…' : 'Download PDF'}
                      </Button>
                      <a
                        href={`/invoice/${doc.shareToken}`}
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
                        onClick={() => void handleCopyLink(doc)}
                        title="Copy client share link"
                      >
                        {copiedId === doc.id ? (
                          <Check className="h-3.5 w-3.5 text-[#059669]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedId === doc.id ? 'Copied' : 'Copy'}
                      </Button>
                      {doc.status === 'draft' && canManageDoc ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDeleteOrVoid(doc)}
                          aria-label={`Delete draft ${doc.docNumber}`}
                          className="h-9 px-3 text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </Button>
                      ) : null}
                      {doc.type === 'invoice' &&
                      canInvoicesManage &&
                      doc.status !== 'draft' &&
                      doc.status !== 'void' &&
                      doc.status !== 'paid' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDeleteOrVoid(doc)}
                          aria-label={`Void invoice ${doc.docNumber}`}
                          className="h-9 px-3 text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Void
                        </Button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Number</th>
                    <th className="px-5 py-2.5">Client</th>
                    <th className="px-5 py-2.5">Status</th>
                    <th className="px-5 py-2.5">Issued / Due</th>
                    <th className="px-5 py-2.5 text-right">Total</th>
                    <th className="px-5 py-2.5 text-right">Balance</th>
                    <th className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {filtered.map((doc) => (
                    <tr key={doc.id} className="hover:bg-[#FAFAF8]">
                      <td className="px-5 py-3">
                        <p className="font-mono text-xs font-semibold text-[#111827]">
                          {doc.docNumber}
                        </p>
                        {doc.title ? (
                          <p className="truncate text-xs text-[#52525B]">{doc.title}</p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 text-[#3F3F46]">{doc.clientName ?? '—'}</td>
                      <td className="px-5 py-3">
                        <StatusPill status={doc.status} />
                      </td>
                      <td className="px-5 py-3 text-xs tabular-nums text-[#52525B]">
                        <p>{formatDate(doc.issueDate)}</p>
                        {doc.dueDate ? <p>Due {formatDate(doc.dueDate)}</p> : null}
                        {doc.validUntil ? <p>Valid {formatDate(doc.validUntil)}</p> : null}
                      </td>
                      <td className="px-5 py-3 text-right font-medium tabular-nums text-[#111827]">
                        {formatPaise(doc.totalPaise, doc.currency)}
                      </td>
                      <td className="px-5 py-3 text-right font-medium tabular-nums">
                        <span
                          className={
                            doc.balanceDuePaise > 0 && doc.status === 'overdue'
                              ? 'text-[#DC2626]'
                              : doc.balanceDuePaise > 0
                                ? 'text-[#D97706]'
                                : 'text-[#059669]'
                          }
                        >
                          {formatPaise(doc.balanceDuePaise, doc.currency)}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          {doc.status === 'draft' &&
                          ((doc.type === 'invoice' && canInvoicesManage) ||
                            (doc.type === 'quote' && canQuotesManage)) ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleMarkSent(doc)}
                              title={`Mark ${doc.type} as sent`}
                            >
                              <Send className="h-3.5 w-3.5" />
                              Mark Sent
                            </Button>
                          ) : null}
                          {doc.type === 'quote' && canInvoicesManage ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleConvert(doc)}
                              title="Convert quote to invoice"
                            >
                              <ArrowRightLeft className="h-3.5 w-3.5" />
                              Convert
                            </Button>
                          ) : null}
                          {doc.type === 'invoice' &&
                          canRecordPayments &&
                          doc.balanceDuePaise > 0 &&
                          doc.status !== 'void' ? (
                            <Button
                              variant="success"
                              size="sm"
                              onClick={() => openPaymentModal(doc)}
                            >
                              <IndianRupee className="h-3.5 w-3.5" />
                              Pay
                            </Button>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCopyLink(doc)}
                            title="Copy client share link"
                          >
                            {copiedId === doc.id ? (
                              <Check className="h-3.5 w-3.5 text-[#059669]" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </Button>
                          <a
                            href={`/invoice/${doc.shareToken}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F4F4F1]"
                            title="Open public invoice page"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            View
                          </a>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={downloadingId === doc.id}
                            onClick={() => void handleDownloadPdf(doc)}
                            title="Download PDF"
                          >
                            {downloadingId === doc.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            {downloadingId === doc.id ? 'Downloading…' : 'Download PDF'}
                          </Button>
                          {doc.status === 'draft' &&
                          ((doc.type === 'invoice' && canInvoicesManage) ||
                            (doc.type === 'quote' && canQuotesManage)) ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDeleteOrVoid(doc)}
                              title={`Delete draft ${doc.type}`}
                              aria-label={`Delete draft ${doc.docNumber}`}
                              className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                          {doc.type === 'invoice' &&
                          canInvoicesManage &&
                          doc.status !== 'draft' &&
                          doc.status !== 'void' &&
                          doc.status !== 'paid' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDeleteOrVoid(doc)}
                              title="Void invoice"
                              aria-label={`Void invoice ${doc.docNumber}`}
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

      {/* Create Document Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={`New ${docForm.type === 'invoice' ? 'Invoice' : 'Quote'}`}
        description="Line items calculate live CGST + SGST (intra-state) or IGST (inter-state)."
        maxWidth="max-w-3xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleCreateDocument()}
              disabled={saving || !docForm.clientId}
            >
              {saving ? 'Creating…' : `Create ${docForm.type === 'invoice' ? 'Invoice' : 'Quote'}`}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Select
              label="Client"
              required
              value={docForm.clientId}
              onChange={(e) => setDocForm({ ...docForm, clientId: e.target.value })}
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
              value={docForm.projectId}
              onChange={(e) => setDocForm({ ...docForm, projectId: e.target.value })}
            >
              <option value="">No linked project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select
              label="Currency"
              value={docForm.currency}
              onChange={(e) =>
                setDocForm({ ...docForm, currency: e.target.value as CurrencyCode })
              }
            >
              <option value="INR">INR (₹)</option>
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
              <option value="GBP">GBP (£)</option>
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              label="Title / Subject"
              placeholder="e.g. Website Redesign — Phase 1"
              value={docForm.title}
              onChange={(e) => setDocForm({ ...docForm, title: e.target.value })}
            />
            <Input
              label="Issue Date"
              type="date"
              value={docForm.issueDate}
              onChange={(e) => setDocForm({ ...docForm, issueDate: e.target.value })}
            />
            {docForm.type === 'invoice' ? (
              <Input
                label="Due Date"
                type="date"
                value={docForm.dueDate}
                onChange={(e) => setDocForm({ ...docForm, dueDate: e.target.value })}
              />
            ) : (
              <Input
                label="Valid Until"
                type="date"
                value={docForm.validUntil}
                onChange={(e) => setDocForm({ ...docForm, validUntil: e.target.value })}
              />
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-semibold text-[#111827]">GST Supply Type</p>
              <p className="text-[11px] text-[#52525B]">
                {docForm.isInterstate
                  ? 'Inter-state supply: IGST applied'
                  : 'Intra-state supply: Split evenly into CGST + SGST'}
              </p>
            </div>
            <div className="flex w-full rounded-[6px] border border-[#D4D4CE] bg-white p-0.5 text-xs sm:inline-flex sm:w-auto">
              <button
                type="button"
                onClick={() => setDocForm({ ...docForm, isInterstate: false })}
                className={cn(
                  'flex-1 rounded px-2.5 py-1.5 font-medium sm:flex-initial sm:py-1',
                  !docForm.isInterstate ? 'bg-[#18181B] text-white' : 'text-[#52525B]',
                )}
              >
                CGST + SGST
              </button>
              <button
                type="button"
                onClick={() => setDocForm({ ...docForm, isInterstate: true })}
                className={cn(
                  'flex-1 rounded px-2.5 py-1.5 font-medium sm:flex-initial sm:py-1',
                  docForm.isInterstate ? 'bg-[#18181B] text-white' : 'text-[#52525B]',
                )}
              >
                IGST
              </button>
            </div>
          </div>

          {/* Line Items */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                Line Items
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setLineItems((prev) => [...prev, makeLineItem(defaultTaxRatePct)])}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Item
              </Button>
            </div>
            <div className="hidden px-2.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#71717A] md:grid md:grid-cols-[minmax(0,1fr)_82px_60px_72px_92px_68px_32px] md:gap-2">
              <span>Description</span>
              <span>SAC / HSN</span>
              <span>Qty</span>
              <span>Unit</span>
              <span>Rate ({docForm.currency === 'INR' ? '₹' : docForm.currency})</span>
              <span>GST %</span>
              <span aria-hidden="true" />
            </div>
            <div className="space-y-2.5">
              {lineItems.map((item, idx) => (
                <div
                  key={item.id}
                  className="space-y-2.5 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8]/60 p-3 md:grid md:grid-cols-[minmax(0,1fr)_82px_60px_72px_92px_68px_32px] md:items-center md:gap-2 md:space-y-0 md:bg-white md:p-2"
                >
                  <div className="flex items-center justify-between md:hidden">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#71717A]">
                      Item {idx + 1}
                    </span>
                    <button
                      type="button"
                      disabled={lineItems.length === 1}
                      onClick={() =>
                        setLineItems((prev) => prev.filter((l) => l.id !== item.id))
                      }
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-30"
                      aria-label={`Remove line item ${idx + 1}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <label className="block md:contents">
                    <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                      Description
                    </span>
                    <input
                      placeholder="e.g. Website design & build"
                      value={item.description}
                      onChange={(e) =>
                        setLineItems((prev) =>
                          prev.map((l) =>
                            l.id === item.id ? { ...l, description: e.target.value } : l,
                          ),
                        )
                      }
                      className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-xs text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-2"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5 md:contents">
                    <label className="block md:contents">
                      <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                        SAC / HSN
                      </span>
                      <input
                        placeholder="998314"
                        value={item.hsnSac}
                        onChange={(e) =>
                          setLineItems((prev) =>
                            prev.map((l) =>
                              l.id === item.id ? { ...l, hsnSac: e.target.value } : l,
                            ),
                          )
                        }
                        className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 font-mono text-xs text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-2"
                      />
                    </label>
                    <label className="block md:contents">
                      <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                        Qty
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        placeholder="1"
                        value={item.quantity}
                        onChange={(e) =>
                          setLineItems((prev) =>
                            prev.map((l) =>
                              l.id === item.id ? { ...l, quantity: e.target.value } : l,
                            ),
                          )
                        }
                        className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-xs tabular-nums text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-2"
                      />
                    </label>
                    <label className="block md:contents">
                      <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                        Unit
                      </span>
                      <input
                        placeholder="service"
                        value={item.unit}
                        onChange={(e) =>
                          setLineItems((prev) =>
                            prev.map((l) =>
                              l.id === item.id ? { ...l, unit: e.target.value } : l,
                            ),
                          )
                        }
                        className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-xs text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-2"
                      />
                    </label>
                    <label className="block md:contents">
                      <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                        Rate ({docForm.currency === 'INR' ? '₹' : docForm.currency})
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        placeholder="0"
                        value={item.unitPriceRupees}
                        onChange={(e) =>
                          setLineItems((prev) =>
                            prev.map((l) =>
                              l.id === item.id ? { ...l, unitPriceRupees: e.target.value } : l,
                            ),
                          )
                        }
                        className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2.5 text-xs tabular-nums text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-2"
                      />
                    </label>
                    <label className="col-span-2 block sm:col-span-1 md:contents">
                      <span className="mb-1 block text-[11px] font-medium text-[#52525B] md:hidden">
                        GST %
                      </span>
                      <select
                        aria-label="GST rate"
                        value={item.taxRatePct}
                        onChange={(e) =>
                          setLineItems((prev) =>
                            prev.map((l) =>
                              l.id === item.id ? { ...l, taxRatePct: e.target.value } : l,
                            ),
                          )
                        }
                        className="h-9 w-full rounded-[6px] border border-[#D4D4CE] bg-white px-2 text-xs tabular-nums text-[#111827] focus:border-[#18181B] focus:outline-none md:h-8 md:px-1.5"
                      >
                        <option value="0">0%</option>
                        <option value="5">5%</option>
                        <option value="12">12%</option>
                        <option value="18">18%</option>
                        <option value="28">28%</option>
                        {!['0', '5', '12', '18', '28'].includes(item.taxRatePct) ? (
                          <option value={item.taxRatePct}>{item.taxRatePct}%</option>
                        ) : null}
                      </select>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={lineItems.length === 1}
                    onClick={() =>
                      setLineItems((prev) => prev.filter((l) => l.id !== item.id))
                    }
                    className="hidden h-8 w-8 items-center justify-center rounded text-[#A1A1AA] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-30 md:flex"
                    aria-label="Remove line item"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Input
                label="Discount (major units)"
                type="number"
                value={docForm.discountRupees}
                onChange={(e) => setDocForm({ ...docForm, discountRupees: e.target.value })}
              />
              <Textarea
                label="Terms"
                rows={2}
                value={docForm.terms}
                onChange={(e) => setDocForm({ ...docForm, terms: e.target.value })}
              />
            </div>
            <div className="w-full rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5 text-xs">
              <div className="flex justify-between py-1">
                <span className="text-[#52525B]">Subtotal</span>
                <span className="tabular-nums text-[#111827]">
                  {formatPaise(liveTotals.subtotalPaise, docForm.currency)}
                </span>
              </div>
              {liveTotals.discountPaise > 0 ? (
                <div className="flex justify-between py-1">
                  <span className="text-[#52525B]">Discount</span>
                  <span className="tabular-nums text-[#059669]">
                    −{formatPaise(liveTotals.discountPaise, docForm.currency)}
                  </span>
                </div>
              ) : null}
              {liveTotals.taxTotalPaise === 0 ? (
                <div className="flex justify-between py-1">
                  <span className="text-[#52525B]">Tax (Non-GST)</span>
                  <span className="tabular-nums text-[#111827]">
                    {formatPaise(0, docForm.currency)}
                  </span>
                </div>
              ) : docForm.isInterstate ? (
                <div className="flex justify-between py-1">
                  <span className="text-[#52525B]">IGST</span>
                  <span className="tabular-nums text-[#111827]">
                    {formatPaise(liveTotals.igstPaise, docForm.currency)}
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between py-1">
                    <span className="text-[#52525B]">CGST</span>
                    <span className="tabular-nums text-[#111827]">
                      {formatPaise(liveTotals.cgstPaise, docForm.currency)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-[#52525B]">SGST</span>
                    <span className="tabular-nums text-[#111827]">
                      {formatPaise(liveTotals.sgstPaise, docForm.currency)}
                    </span>
                  </div>
                </>
              )}
              <div className="mt-2 flex justify-between border-t border-[#D4D4CE] pt-2 text-sm font-semibold text-[#111827]">
                <span>Total</span>
                <span className="tabular-nums">
                  {formatPaise(liveTotals.totalPaise, docForm.currency)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </Modal>

      {/* Record Payment Modal */}
      <Modal
        open={Boolean(paymentDoc)}
        onClose={() => setPaymentDoc(null)}
        title={`Record Payment · ${paymentDoc?.docNumber ?? ''}`}
        description={
          paymentDoc
            ? `Balance due: ${formatPaise(paymentDoc.balanceDuePaise, paymentDoc.currency)}`
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setPaymentDoc(null)}>
              Cancel
            </Button>
            <Button variant="success" disabled={saving} onClick={() => void handleRecordPayment()}>
              {saving ? 'Recording…' : 'Record Payment'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            label={`Amount (${paymentDoc?.currency ?? 'INR'})`}
            type="number"
            required
            value={paymentForm.amountRupees}
            onChange={(e) => setPaymentForm({ ...paymentForm, amountRupees: e.target.value })}
          />
          <Select
            label="Payment Method"
            value={paymentForm.method}
            onChange={(e) =>
              setPaymentForm({ ...paymentForm, method: e.target.value as PaymentMethod })
            }
          >
            <option value="upi">UPI</option>
            <option value="bank_transfer">Bank Transfer (NEFT / IMPS / RTGS)</option>
            <option value="card">Card</option>
            <option value="cash">Cash</option>
            <option value="cheque">Cheque</option>
            <option value="other">Other</option>
          </Select>
          <Input
            label="UTR / Reference ID"
            placeholder="e.g. 432198765432"
            value={paymentForm.reference}
            onChange={(e) => setPaymentForm({ ...paymentForm, reference: e.target.value })}
          />
          <Input
            label="Payment Date"
            type="date"
            value={paymentForm.paidAt}
            onChange={(e) => setPaymentForm({ ...paymentForm, paidAt: e.target.value })}
          />
          <Textarea
            label="Notes"
            rows={2}
            value={paymentForm.notes}
            onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
          />
        </div>
      </Modal>
    </div>
  );
}
