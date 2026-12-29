import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Plus, Trash2, Upload } from 'lucide-react';
import type { CurrencyCode, ExpenseDTO, ProjectDTO } from '../../shared/types';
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
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  StatTile,
  Textarea,
} from '../components/Ui';

const EXPENSE_CATEGORIES = [
  'Software & SaaS',
  'Hosting & Infra',
  'Contractor Payout',
  'Domains',
  'Marketing',
  'Hardware',
  'Travel & Meals',
  'Office & Ops',
  'Tax & Legal',
  'Other',
] as const;

export function ExpensesPage() {
  const { can, canAny } = usePermissions();
  const canView = can('expenses.view');
  const canManage = can('expenses.manage');

  const [expenses, setExpenses] = useState<ExpenseDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    category: 'Software & SaaS',
    vendor: '',
    description: '',
    projectId: '',
    amountRupees: '',
    taxRupees: '0',
    currency: 'INR' as CurrencyCode,
    expenseDate: todayInputValue(),
    isReimbursable: false,
    notes: '',
  });
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [expRes, projRes] = await Promise.all([
        apiFetch<ExpenseDTO[] | Record<string, unknown>>('/api/v1/expenses'),
        canAny(['projects.view_all', 'projects.view_assigned'])
          ? apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects')
          : Promise.resolve<ProjectDTO[]>([]),
      ]);
      setExpenses(extractList<ExpenseDTO>(expRes, 'expenses'));
      setProjects(extractList<ProjectDTO>(projRes, 'projects'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load expenses.');
    } finally {
      setLoading(false);
    }
  }, [canAny]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const totalSpendInr = useMemo(
    () =>
      expenses
        .filter((e) => e.currency === 'INR')
        .reduce((acc, e) => acc + e.amountPaise, 0),
    [expenses],
  );

  if (!canView) {
    return <AccessDenied permission="expenses.view" />;
  }

  const uploadReceipt = async (expenseId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    await apiFetch(`/api/v1/expenses/${expenseId}/receipt`, {
      method: 'POST',
      body: fd,
    });
  };

  const handleCreate = async () => {
    if (!form.description.trim() || !form.amountRupees) return;
    setSaving(true);
    setError(null);
    try {
      const created = await apiFetch<ExpenseDTO | { expense: ExpenseDTO }>('/api/v1/expenses', {
        method: 'POST',
        body: JSON.stringify({
          category: form.category,
          vendor: form.vendor.trim() || null,
          description: form.description.trim(),
          projectId: form.projectId || null,
          amountPaise: rupeesToPaise(form.amountRupees),
          taxPaise: rupeesToPaise(form.taxRupees),
          currency: form.currency,
          expenseDate: form.expenseDate,
          isReimbursable: form.isReimbursable,
          notes: form.notes.trim() || null,
        }),
      });
      const expObj = 'expense' in created ? created.expense : created;
      if (receiptFile && expObj.id) {
        await uploadReceipt(expObj.id, receiptFile);
      }
      setModalOpen(false);
      setReceiptFile(null);
      setForm({
        category: 'Software & SaaS',
        vendor: '',
        description: '',
        projectId: '',
        amountRupees: '',
        taxRupees: '0',
        currency: 'INR',
        expenseDate: todayInputValue(),
        isReimbursable: false,
        notes: '',
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (expense: ExpenseDTO) => {
    if (!window.confirm(`Delete expense "${expense.description}"?`)) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/expenses/${expense.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete expense.');
    }
  };

  const handleReceiptDownload = async (expense: ExpenseDTO) => {
    setError(null);
    const filename = expense.receiptR2Key?.split('/').pop() || `receipt-${expense.id}`;
    try {
      await downloadBlob(`/api/v1/expenses/${expense.id}/receipt`, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Receipt download failed.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Expenses"
        description="Track studio overhead, contractor payouts, and R2-stored receipts."
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              Log Expense
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile
          label="Total Spend (INR)"
          value={formatPaise(totalSpendInr, 'INR')}
          hint={`${expenses.length} recorded entries`}
        />
        <StatTile
          label="With Receipts"
          value={String(expenses.filter((e) => Boolean(e.receiptR2Key)).length)}
          hint="Stored securely in R2"
        />
        <StatTile
          label="Reimbursable"
          value={String(expenses.filter((e) => e.isReimbursable).length)}
          hint="Flagged for settlement"
        />
      </div>

      <input
        ref={uploadInputRef}
        type="file"
        className="hidden"
        accept="image/*,application/pdf"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file || !uploadTargetId) return;
          setError(null);
          try {
            await uploadReceipt(uploadTargetId, file);
            await load();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Receipt upload failed.');
          } finally {
            setUploadTargetId(null);
          }
        }}
      />

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading expenses…</div>
        ) : expenses.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No expenses recorded"
              description="Log software subscriptions, contractor payouts, and vendor bills."
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-[#E5E5E0] md:hidden">
              {expenses.map((exp) => (
                <article key={exp.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[#111827]">
                        {exp.description}
                      </p>
                      {exp.vendor ? (
                        <p className="mt-0.5 break-words text-xs text-[#52525B]">{exp.vendor}</p>
                      ) : null}
                    </div>
                    <p className="shrink-0 text-sm font-semibold tabular-nums text-[#111827]">
                      {formatPaise(exp.amountPaise, exp.currency)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge>{exp.category}</Badge>
                    {exp.isReimbursable ? <Badge tone="amber">Reimbursable</Badge> : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#52525B]">
                    <span>{exp.projectName ?? 'General'}</span>
                    <span aria-hidden="true" className="text-[#D4D4CE]">·</span>
                    <span className="tabular-nums">{formatDate(exp.expenseDate)}</span>
                  </div>

                  {exp.receiptR2Key || canManage ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {exp.receiptR2Key ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => void handleReceiptDownload(exp)}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download Receipt
                        </Button>
                      ) : canManage ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 px-3"
                          onClick={() => {
                            setUploadTargetId(exp.id);
                            uploadInputRef.current?.click();
                          }}
                        >
                          <Upload className="h-3.5 w-3.5" />
                          Upload Receipt
                        </Button>
                      ) : null}
                      {canManage ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDelete(exp)}
                          className="h-9 px-3 text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>

            {/* Desktop & Tablet Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Date</th>
                    <th className="px-5 py-2.5">Description</th>
                    <th className="px-5 py-2.5">Category</th>
                    <th className="px-5 py-2.5">Project</th>
                    <th className="px-5 py-2.5">Receipt</th>
                    <th className="px-5 py-2.5 text-right">Amount</th>
                    <th className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {expenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-[#FAFAF8]">
                      <td className="px-5 py-3 text-xs tabular-nums text-[#52525B]">
                        {formatDate(exp.expenseDate)}
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-medium text-[#111827]">{exp.description}</p>
                        {exp.vendor ? (
                          <p className="text-xs text-[#52525B]">{exp.vendor}</p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3">
                        <Badge>{exp.category}</Badge>
                      </td>
                      <td className="px-5 py-3 text-xs text-[#52525B]">
                        {exp.projectName ?? 'General'}
                      </td>
                      <td className="px-5 py-3">
                        {exp.receiptR2Key ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleReceiptDownload(exp)}
                          >
                            <Download className="h-3 w-3" />
                            Receipt
                          </Button>
                        ) : canManage ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setUploadTargetId(exp.id);
                              uploadInputRef.current?.click();
                            }}
                          >
                            <Upload className="h-3 w-3" />
                            Upload
                          </Button>
                        ) : (
                          <span className="text-xs text-[#A1A1AA]">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right font-medium tabular-nums text-[#111827]">
                        {formatPaise(exp.amountPaise, exp.currency)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {canManage ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleDelete(exp)}
                            className="text-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        ) : null}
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
        title="Log Expense"
        maxWidth="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={saving || !form.description.trim() || !form.amountRupees}
              onClick={() => void handleCreate()}
            >
              {saving ? 'Saving…' : 'Save Expense'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Input
              label="Description"
              required
              placeholder="e.g. Figma Organization Seat"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <Select
            label="Category"
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
          >
            {EXPENSE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </Select>
          <Input
            label="Vendor"
            value={form.vendor}
            onChange={(e) => setForm({ ...form, vendor: e.target.value })}
          />
          <Input
            label="Amount (major units)"
            type="number"
            required
            value={form.amountRupees}
            onChange={(e) => setForm({ ...form, amountRupees: e.target.value })}
          />
          <Input
            label="GST / Tax portion"
            type="number"
            value={form.taxRupees}
            onChange={(e) => setForm({ ...form, taxRupees: e.target.value })}
          />
          <Input
            label="Expense Date"
            type="date"
            value={form.expenseDate}
            onChange={(e) => setForm({ ...form, expenseDate: e.target.value })}
          />
          <Select
            label="Project (optional)"
            value={form.projectId}
            onChange={(e) => setForm({ ...form, projectId: e.target.value })}
          >
            <option value="">General studio</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <div className="sm:col-span-2">
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-[#27272A]">
                Receipt file (PDF or Image)
              </span>
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
                className="block w-full text-xs text-[#52525B] file:mr-3 file:rounded-[6px] file:border file:border-[#D4D4CE] file:bg-[#F7F7F5] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[#111827]"
              />
            </label>
          </div>
          <div className="sm:col-span-2">
            <label className="inline-flex items-center gap-2 text-xs text-[#27272A]">
              <input
                type="checkbox"
                checked={form.isReimbursable}
                onChange={(e) => setForm({ ...form, isReimbursable: e.target.checked })}
              />
              Reimbursable expense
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
