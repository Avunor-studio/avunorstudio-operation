import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download, Smartphone } from 'lucide-react';
import type { PublicInvoiceDTO } from '../../shared/types';
import { apiFetch, downloadBlob } from '../lib/api';
import { formatBps, formatDate, formatPaise, labelize } from '../lib/format';
import { Button, StatusPill } from '../components/Ui';

type PublicInvoicePayload = PublicInvoiceDTO & {
  upiQrSvg?: string;
  upiUri?: string;
};

export function PublicInvoicePage() {
  const { token } = useParams<{ token: string }>();
  const [invoice, setInvoice] = useState<PublicInvoicePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [logoVisible, setLogoVisible] = useState(true);

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    setError(null);
    apiFetch<PublicInvoicePayload>(`/api/public/invoice/${encodeURIComponent(token)}`, {
      skipAuth: true,
    })
      .then((data) => setInvoice(data))
      .catch((err) => setError(err instanceof Error ? err.message : 'Invoice not found.'))
      .finally(() => setLoading(false));
  }, [token]);

  const handleDownload = async () => {
    if (!token || !invoice) return;
    await downloadBlob(
      `/api/public/invoice/${encodeURIComponent(token)}/pdf?download=1`,
      `${invoice.docNumber}.pdf`,
      true,
    );
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] text-sm text-[#52525B]">
        Loading invoice…
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] px-4">
        <div className="max-w-md rounded-[12px] border border-[#E5E5E0] bg-white p-8 text-center">
          <h1 className="studio-heading text-lg font-semibold text-[#111827]">
            Document Unavailable
          </h1>
          <p className="mt-2 text-sm text-[#52525B]">{error ?? 'This link may have expired.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F7F5] px-3 py-4 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-4xl">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-[#111827]">
              {invoice.docNumber}
            </span>
            <StatusPill status={invoice.status} />
          </div>
          <Button
            size="sm"
            className="h-10 w-full sm:h-8 sm:w-auto"
            onClick={() => void handleDownload()}
          >
            <Download className="h-3.5 w-3.5" />
            Download PDF
          </Button>
        </div>

        <article className="overflow-hidden rounded-[12px] border border-[#E5E5E0] bg-white">
          <div className="flex flex-col justify-between gap-5 border-b border-[#E5E5E0] p-4 sm:flex-row sm:gap-6 sm:p-8">
            <div className="min-w-0 break-words">
              {logoVisible ? (
                <img
                  src="/api/public/logo"
                  alt={`${invoice.studio.studioName} logo`}
                  onError={() => setLogoVisible(false)}
                  className="mb-3 h-10 w-auto max-w-[160px] object-contain"
                />
              ) : null}
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#71717A]">
                {invoice.type === 'quote' ? 'Tax Estimate / Quote' : 'Tax Invoice'}
              </p>
              <h1 className="studio-heading mt-1 text-xl font-semibold text-[#111827] sm:text-2xl">
                {invoice.studio.studioName}
              </h1>
              {invoice.studio.legalName ? (
                <p className="text-xs text-[#52525B]">{invoice.studio.legalName}</p>
              ) : null}
              {invoice.studio.address ? (
                <p className="mt-2 whitespace-pre-line text-xs text-[#52525B]">
                  {invoice.studio.address}
                </p>
              ) : null}
              {invoice.studio.gstin ? (
                <p className="mt-1 break-all font-mono text-xs text-[#111827]">
                  GSTIN: {invoice.studio.gstin}
                </p>
              ) : null}
            </div>

            <div className="min-w-0 break-words text-sm sm:text-right">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#71717A]">
                Bill To
              </p>
              <p className="mt-1 font-semibold text-[#111827]">{invoice.client.name}</p>
              {invoice.client.companyName ? (
                <p className="text-xs text-[#52525B]">{invoice.client.companyName}</p>
              ) : null}
              {invoice.client.billingAddress ? (
                <p className="mt-1 whitespace-pre-line text-xs text-[#52525B]">
                  {invoice.client.billingAddress}
                </p>
              ) : null}
              {invoice.client.gstin ? (
                <p className="mt-1 break-all font-mono text-xs text-[#111827]">
                  GSTIN: {invoice.client.gstin}
                </p>
              ) : null}
              <div className="mt-3 space-y-0.5 text-xs tabular-nums text-[#52525B]">
                <p>Issued: {formatDate(invoice.issueDate)}</p>
                {invoice.dueDate ? <p>Due: {formatDate(invoice.dueDate)}</p> : null}
              </div>
            </div>
          </div>

          <div className="p-4 sm:p-8">
            {/* Mobile Line Item Cards */}
            <div className="divide-y divide-[#E5E5E0] rounded-[8px] border border-[#E5E5E0] sm:hidden">
              {invoice.items.map((item, idx) => (
                <div key={`${item.description}-${idx}`} className="space-y-1.5 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 break-words text-sm font-medium text-[#111827]">
                      {item.description}
                    </p>
                    <p className="shrink-0 text-sm font-semibold tabular-nums text-[#111827]">
                      {formatPaise(item.lineTotalPaise, invoice.currency)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#52525B]">
                    <span className="tabular-nums">
                      {item.quantity} × {formatPaise(item.unitPricePaise, invoice.currency)}
                    </span>
                    {item.hsnSac ? (
                      <span className="font-mono text-[11px] text-[#71717A]">
                        SAC: {item.hsnSac}
                      </span>
                    ) : null}
                    <span className="tabular-nums">GST {formatBps(item.taxRateBps)}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Tablet & Desktop Table */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] text-[11px] font-semibold uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="pb-2.5 pr-4">Description</th>
                    <th className="pb-2.5 pr-4">SAC/HSN</th>
                    <th className="pb-2.5 pr-4 text-right">Qty</th>
                    <th className="pb-2.5 pr-4 text-right">Rate</th>
                    <th className="pb-2.5 pr-4 text-right">GST</th>
                    <th className="pb-2.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {invoice.items.map((item, idx) => (
                    <tr key={`${item.description}-${idx}`}>
                      <td className="py-3 pr-4 font-medium text-[#111827]">{item.description}</td>
                      <td className="py-3 pr-4 font-mono text-xs text-[#52525B]">
                        {item.hsnSac ?? '—'}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-[#3F3F46]">
                        {item.quantity}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-[#3F3F46]">
                        {formatPaise(item.unitPricePaise, invoice.currency)}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-[#52525B]">
                        {formatBps(item.taxRateBps)}
                      </td>
                      <td className="py-3 text-right font-medium tabular-nums text-[#111827]">
                        {formatPaise(item.lineTotalPaise, invoice.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-6 flex flex-col justify-between gap-6 sm:flex-row">
              <div className="min-w-0 space-y-4 break-words sm:max-w-sm">
                {invoice.payments.length > 0 ? (
                  <div>
                    <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                      Payment History
                    </h2>
                    <div className="mt-2 space-y-1.5 text-xs">
                      {invoice.payments.map((p, idx) => (
                        <div
                          key={`${p.reference ?? p.paidAt}-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded border border-[#E5E5E0] bg-[#FAFAF8] px-3 py-1.5"
                        >
                          <span className="tabular-nums text-[#3F3F46]">
                            {formatDate(p.paidAt)} · {labelize(p.method)}
                            {p.reference ? ` (${p.reference})` : ''}
                          </span>
                          <span className="font-semibold tabular-nums text-[#059669]">
                            {formatPaise(p.amountPaise, invoice.currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {invoice.notes ? (
                  <p className="whitespace-pre-line text-xs text-[#52525B]">{invoice.notes}</p>
                ) : null}
                {invoice.terms ? (
                  <p className="whitespace-pre-line text-xs text-[#71717A]">{invoice.terms}</p>
                ) : null}
              </div>

              <div className="w-full space-y-1.5 text-sm sm:max-w-xs">
                <div className="flex justify-between">
                  <span className="text-[#52525B]">Subtotal</span>
                  <span className="tabular-nums text-[#111827]">
                    {formatPaise(invoice.subtotalPaise, invoice.currency)}
                  </span>
                </div>
                {invoice.discountPaise > 0 ? (
                  <div className="flex justify-between">
                    <span className="text-[#52525B]">Discount</span>
                    <span className="tabular-nums text-[#059669]">
                      −{formatPaise(invoice.discountPaise, invoice.currency)}
                    </span>
                  </div>
                ) : null}
                {invoice.taxTotalPaise === 0 ? (
                  <div className="flex justify-between">
                    <span className="text-[#52525B]">Tax (Non-GST)</span>
                    <span className="tabular-nums text-[#111827]">
                      {formatPaise(0, invoice.currency)}
                    </span>
                  </div>
                ) : invoice.isInterstate ? (
                  <div className="flex justify-between">
                    <span className="text-[#52525B]">IGST</span>
                    <span className="tabular-nums text-[#111827]">
                      {formatPaise(invoice.igstPaise, invoice.currency)}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="text-[#52525B]">CGST</span>
                      <span className="tabular-nums text-[#111827]">
                        {formatPaise(invoice.cgstPaise, invoice.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#52525B]">SGST</span>
                      <span className="tabular-nums text-[#111827]">
                        {formatPaise(invoice.sgstPaise, invoice.currency)}
                      </span>
                    </div>
                  </>
                )}
                <div className="flex justify-between border-t border-[#E5E5E0] pt-2 font-semibold text-[#111827]">
                  <span>Total</span>
                  <span className="tabular-nums">
                    {formatPaise(invoice.totalPaise, invoice.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-[#059669]">
                  <span>Paid</span>
                  <span className="tabular-nums">
                    {formatPaise(invoice.amountPaidPaise, invoice.currency)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[#E5E5E0] pt-2 text-base font-semibold text-[#111827]">
                  <span>Balance Due</span>
                  <span className="tabular-nums">
                    {formatPaise(invoice.balanceDuePaise, invoice.currency)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {invoice.studio.bankAccountNumber || invoice.upiQrSvg || invoice.upiUri ? (
            <div className="flex flex-col justify-between gap-5 border-t border-[#E5E5E0] bg-[#FAFAF8] p-4 sm:flex-row sm:items-center sm:gap-6 sm:p-8">
              <div className="min-w-0 space-y-1 break-words text-xs text-[#3F3F46]">
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Bank Transfer (NEFT / IMPS / RTGS)
                </p>
                {invoice.studio.bankAccountName ? (
                  <p>
                    Account Name:{' '}
                    <span className="font-medium text-[#111827]">
                      {invoice.studio.bankAccountName}
                    </span>
                  </p>
                ) : null}
                {invoice.studio.bankName ? <p>Bank: {invoice.studio.bankName}</p> : null}
                {invoice.studio.bankAccountNumber ? (
                  <p className="break-all font-mono text-[#111827]">
                    A/C: {invoice.studio.bankAccountNumber}
                  </p>
                ) : null}
                {invoice.studio.bankIfsc ? (
                  <p className="font-mono text-[#111827]">IFSC: {invoice.studio.bankIfsc}</p>
                ) : null}
                {invoice.studio.upiId ? (
                  <p className="break-all font-mono text-[#111827]">UPI: {invoice.studio.upiId}</p>
                ) : null}
              </div>

              {invoice.upiQrSvg || invoice.upiUri ? (
                <div className="flex w-full flex-col items-center rounded-[10px] border border-[#E5E5E0] bg-white p-4 sm:w-auto sm:p-3">
                  {invoice.upiQrSvg ? (
                    <>
                      <div
                        className="h-40 w-40 sm:h-36 sm:w-36 [&>svg]:h-full [&>svg]:w-full"
                        dangerouslySetInnerHTML={{ __html: invoice.upiQrSvg }}
                      />
                      <span className="mt-1.5 text-[11px] font-medium text-[#111827]">
                        Scan to pay via UPI
                      </span>
                    </>
                  ) : null}
                  {invoice.upiUri ? (
                    <a
                      href={invoice.upiUri}
                      className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[8px] bg-[#18181B] px-4 text-sm font-medium text-white transition-colors hover:bg-[#27272A] sm:hidden"
                    >
                      <Smartphone className="h-4 w-4" />
                      Pay via UPI App
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </article>
      </div>
    </div>
  );
}
