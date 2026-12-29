import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, Download } from 'lucide-react';
import type { PublicContractDTO } from '../../shared/types';
import { apiFetch, downloadBlob } from '../lib/api';
import { formatDate, formatDateTime, formatPaise } from '../lib/format';
import { Button, ErrorBanner, Input, StatusPill } from '../components/Ui';

export function PublicContractPage() {
  const { token } = useParams<{ token: string }>();
  const [contract, setContract] = useState<PublicContractDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [logoVisible, setLogoVisible] = useState(true);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [signing, setSigning] = useState(false);

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    setError(null);
    apiFetch<PublicContractDTO>(`/api/public/contract/${encodeURIComponent(token)}`, {
      skipAuth: true,
    })
      .then((data) => setContract(data))
      .catch((err) => setError(err instanceof Error ? err.message : 'Contract not found.'))
      .finally(() => setLoading(false));
  }, [token]);

  const handleSign = async () => {
    if (!token || !fullName.trim() || !email.trim() || !agreed) return;
    setSigning(true);
    setError(null);
    try {
      const updated = await apiFetch<PublicContractDTO>(
        `/api/public/contract/${encodeURIComponent(token)}/sign`,
        {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({
            signerName: fullName.trim(),
            signerEmail: email.trim(),
            accepted: true,
          }),
        },
      );
      setContract(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign agreement.');
    } finally {
      setSigning(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!token || !contract) return;
    await downloadBlob(
      `/api/public/contract/${encodeURIComponent(token)}/pdf?download=1`,
      `${contract.contractNumber}.pdf`,
      true,
    );
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] text-sm text-[#52525B]">
        Loading agreement…
      </div>
    );
  }

  if (!contract) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] px-4">
        <div className="max-w-md rounded-[12px] border border-[#E5E5E0] bg-white p-8 text-center">
          <h1 className="studio-heading text-lg font-semibold text-[#111827]">
            Agreement Unavailable
          </h1>
          <p className="mt-2 text-sm text-[#52525B]">{error ?? 'This signing link is invalid.'}</p>
        </div>
      </div>
    );
  }

  const isSigned = contract.status === 'signed' || Boolean(contract.signedAt);

  return (
    <div className="min-h-screen bg-[#F7F7F5] px-3 py-4 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-[#111827]">
              {contract.contractNumber}
            </span>
            <StatusPill status={contract.status} />
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="h-10 w-full sm:h-8 sm:w-auto"
            onClick={() => void handleDownloadPdf()}
          >
            <Download className="h-3.5 w-3.5" />
            {isSigned ? 'Download Signed PDF' : 'Download PDF'}
          </Button>
        </div>

        {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

        {isSigned ? (
          <div className="mb-5 flex items-start gap-3 rounded-[10px] border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3.5 text-sm text-[#065F46]">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="min-w-0 break-words">
              <p className="font-semibold">Agreement Signed</p>
              <p className="mt-0.5 text-xs tabular-nums">
                Signed by {contract.signedByName} on {formatDateTime(contract.signedAt)}.
              </p>
            </div>
          </div>
        ) : null}

        <article className="overflow-hidden rounded-[12px] border border-[#E5E5E0] bg-white">
          <header className="border-b border-[#E5E5E0] p-4 sm:p-8">
            {logoVisible ? (
              <img
                src="/api/public/logo"
                alt={`${contract.studio.studioName} logo`}
                onError={() => setLogoVisible(false)}
                className="mb-3 h-10 w-auto max-w-[160px] object-contain"
              />
            ) : null}
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#71717A]">
              {contract.studio.studioName} · Client Agreement
            </p>
            <h1 className="studio-heading mt-1 break-words text-xl font-semibold text-[#111827] sm:text-2xl">
              {contract.title}
            </h1>
            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3 sm:gap-4">
              <div className="min-w-0 break-words">
                <p className="uppercase text-[#71717A]">Client</p>
                <p className="mt-0.5 font-medium text-[#111827]">{contract.client.name}</p>
                {contract.client.companyName ? (
                  <p className="text-[#52525B]">{contract.client.companyName}</p>
                ) : null}
              </div>
              <div>
                <p className="uppercase text-[#71717A]">Effective Date</p>
                <p className="mt-0.5 font-medium tabular-nums text-[#111827]">
                  {formatDate(contract.effectiveDate)}
                </p>
              </div>
              <div>
                <p className="uppercase text-[#71717A]">Contract Value</p>
                <p className="mt-0.5 font-medium tabular-nums text-[#111827]">
                  {contract.valuePaise != null
                    ? formatPaise(contract.valuePaise, contract.currency)
                    : 'As per scope'}
                </p>
              </div>
            </div>
          </header>

          <div className="whitespace-pre-line break-words p-4 text-sm leading-relaxed text-[#27272A] sm:p-8">
            {contract.bodyMarkdown}
          </div>

          {!isSigned && contract.status !== 'void' ? (
            <div className="border-t border-[#E5E5E0] bg-[#FAFAF8] p-4 sm:p-8">
              <h2 className="studio-heading text-base font-semibold text-[#111827]">
                Accept &amp; Sign Agreement
              </h2>
              <p className="mt-1 text-xs text-[#52525B]">
                Your typed name, email, timestamp, and IP address are recorded for audit verification.
              </p>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label="Full Name"
                  required
                  placeholder="As on legal records"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
                <Input
                  label="Email"
                  type="email"
                  required
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <label className="mt-4 flex items-start gap-2.5 py-1 text-xs text-[#27272A]">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>I agree to the terms above and authorize this electronic signature.</span>
              </label>
              <div className="mt-4">
                <Button
                  className="h-11 w-full sm:h-9 sm:w-auto"
                  disabled={signing || !fullName.trim() || !email.trim() || !agreed}
                  onClick={() => void handleSign()}
                >
                  {signing ? 'Signing…' : 'Sign Agreement'}
                </Button>
              </div>
            </div>
          ) : null}
        </article>
      </div>
    </div>
  );
}
