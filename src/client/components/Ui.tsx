import {
  forwardRef,
  useEffect,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { X } from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { labelize } from '../lib/format';

export function cn(...inputs: Array<string | undefined | null | false>): string {
  return twMerge(clsx(inputs));
}

export function PageHeader({
  title,
  description,
  actions,
  meta,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-col gap-3 border-b border-[#E5E5E0] pb-4 sm:mb-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {meta ? <div className="mb-1 flex flex-wrap items-center gap-2">{meta}</div> : null}
        <h1 className="studio-heading text-xl font-semibold text-[#111827] sm:text-2xl">{title}</h1>
        {description ? <p className="mt-1 text-sm text-[#52525B]">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div> : null}
    </header>
  );
}

export function Card({
  children,
  className,
  padding = true,
}: {
  children: ReactNode;
  className?: string;
  padding?: boolean;
}) {
  return (
    <div
      className={cn(
        'rounded-[10px] border border-[#E5E5E0] bg-white',
        padding && 'p-4 sm:p-5',
        className,
      )}
    >
      {children}
    </div>
  );
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-[#18181B] text-white hover:bg-[#27272A] border border-[#18181B]',
  secondary: 'bg-white text-[#111827] border border-[#E5E5E0] hover:bg-[#F7F7F5]',
  ghost: 'bg-transparent text-[#52525B] border border-transparent hover:bg-[#EFEFEA] hover:text-[#111827]',
  danger: 'bg-[#DC2626] text-white border border-[#DC2626] hover:bg-[#B91C1C]',
  success: 'bg-[#059669] text-white border border-[#059669] hover:bg-[#047857]',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-9 sm:h-8 px-2.5 text-xs gap-1.5',
  md: 'h-10 sm:h-9 px-3.5 text-sm gap-2',
  lg: 'h-11 sm:h-10 px-4 text-sm gap-2',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-[7px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-50',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...props}
    />
  );
});

export type BadgeTone = 'neutral' | 'emerald' | 'amber' | 'crimson' | 'blue' | 'violet';

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'bg-[#F4F4F1] text-[#3F3F46] border-[#E5E5E0]',
  emerald: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  amber: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
  crimson: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  blue: 'bg-[#EFF6FF] text-[#1E40AF] border-[#BFDBFE]',
  violet: 'bg-[#F5F3FF] text-[#5B21B6] border-[#DDD6FE]',
};

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
        BADGE_TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

const STATUS_TONE_MAP: Record<string, BadgeTone> = {
  paid: 'emerald',
  signed: 'emerald',
  accepted: 'emerald',
  completed: 'emerald',
  active: 'emerald',
  executed: 'emerald',
  approved: 'emerald',
  healthy: 'emerald',
  sent: 'blue',
  viewed: 'blue',
  in_progress: 'blue',
  planned: 'neutral',
  draft: 'neutral',
  archived: 'neutral',
  cancelled: 'neutral',
  void: 'neutral',
  pending: 'amber',
  partially_paid: 'amber',
  on_hold: 'amber',
  expiring_soon: 'amber',
  invited: 'amber',
  overdue: 'crimson',
  expired: 'crimson',
  rejected: 'crimson',
  blocked: 'crimson',
  suspended: 'crimson',
  failed: 'crimson',
};

export function StatusPill({ status, label }: { status: string; label?: string }) {
  const tone = STATUS_TONE_MAP[status] ?? 'neutral';
  return (
    <Badge tone={tone}>
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          tone === 'emerald' && 'bg-[#059669]',
          tone === 'amber' && 'bg-[#D97706]',
          tone === 'crimson' && 'bg-[#DC2626]',
          tone === 'blue' && 'bg-[#2563EB]',
          tone === 'violet' && 'bg-[#7C3AED]',
          tone === 'neutral' && 'bg-[#71717A]',
        )}
      />
      {label ?? labelize(status)}
    </Badge>
  );
}

export function StatTile({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'default' | 'emerald' | 'amber' | 'crimson';
}) {
  return (
    <div className="rounded-[10px] border border-[#E5E5E0] bg-white px-4 py-3.5">
      <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#52525B]">
        {label}
      </p>
      <p
        className={cn(
          'studio-num mt-1.5 break-words text-xl font-semibold tabular-nums sm:text-2xl',
          tone === 'default' && 'text-[#111827]',
          tone === 'emerald' && 'text-[#059669]',
          tone === 'amber' && 'text-[#D97706]',
          tone === 'crimson' && 'text-[#DC2626]',
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-1 text-xs text-[#52525B] tabular-nums">{hint}</p> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[#D6D6CE] bg-[#FAFAF8] px-6 py-12 text-center">
      <h3 className="text-sm font-semibold text-[#111827]">{title}</h3>
      {description ? <p className="mt-1 max-w-sm text-sm text-[#52525B]">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div
        className="fixed inset-0 bg-[#111827]/35 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          'relative z-10 flex max-h-[92dvh] w-full flex-col rounded-t-[16px] border border-[#E5E5E0] border-b-0 bg-white shadow-xl sm:max-h-[90vh] sm:rounded-[12px] sm:border-b',
          maxWidth,
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E5E0] px-4 py-3.5 sm:gap-4 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="studio-heading text-base font-semibold text-[#111827]">{title}</h2>
            {description ? <p className="mt-0.5 text-xs text-[#52525B]">{description}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827] sm:h-7 sm:w-7"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
        {footer ? (
          <div className="pb-safe flex flex-wrap items-center justify-end gap-2 border-t border-[#E5E5E0] bg-[#FAFAF8] px-4 pt-3 sm:rounded-b-[12px] sm:px-5 sm:py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, className, id, ...props },
  ref,
) {
  return (
    <label className="block space-y-1">
      {label ? (
        <span className="block text-xs font-medium text-[#27272A]">
          {label}
          {props.required ? <span className="ml-0.5 text-[#DC2626]">*</span> : null}
        </span>
      ) : null}
      <input
        ref={ref}
        id={id}
        className={cn(
          'h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-3 text-base text-[#111827] placeholder:text-[#A1A1AA] transition-colors focus:border-[#18181B] focus:outline-none disabled:bg-[#F4F4F1] disabled:text-[#71717A] sm:h-9 sm:text-sm',
          error && 'border-[#DC2626] focus:border-[#DC2626]',
          className,
        )}
        {...props}
      />
      {error ? (
        <span className="block text-xs text-[#DC2626]">{error}</span>
      ) : hint ? (
        <span className="block text-xs text-[#71717A]">{hint}</span>
      ) : null}
    </label>
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, className, children, ...props },
  ref,
) {
  return (
    <label className="block space-y-1">
      {label ? (
        <span className="block text-xs font-medium text-[#27272A]">
          {label}
          {props.required ? <span className="ml-0.5 text-[#DC2626]">*</span> : null}
        </span>
      ) : null}
      <select
        ref={ref}
        className={cn(
          'h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-base text-[#111827] transition-colors focus:border-[#18181B] focus:outline-none disabled:bg-[#F4F4F1] disabled:text-[#71717A] sm:h-9 sm:text-sm',
          error && 'border-[#DC2626]',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      {error ? (
        <span className="block text-xs text-[#DC2626]">{error}</span>
      ) : hint ? (
        <span className="block text-xs text-[#71717A]">{hint}</span>
      ) : null}
    </label>
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, className, ...props },
  ref,
) {
  return (
    <label className="block space-y-1">
      {label ? (
        <span className="block text-xs font-medium text-[#27272A]">
          {label}
          {props.required ? <span className="ml-0.5 text-[#DC2626]">*</span> : null}
        </span>
      ) : null}
      <textarea
        ref={ref}
        className={cn(
          'w-full rounded-[7px] border border-[#D4D4CE] bg-white px-3 py-2 text-base text-[#111827] placeholder:text-[#A1A1AA] transition-colors focus:border-[#18181B] focus:outline-none disabled:bg-[#F4F4F1] disabled:text-[#71717A] sm:text-sm',
          error && 'border-[#DC2626]',
          className,
        )}
        {...props}
      />
      {error ? (
        <span className="block text-xs text-[#DC2626]">{error}</span>
      ) : hint ? (
        <span className="block text-xs text-[#71717A]">{hint}</span>
      ) : null}
    </label>
  );
});

export function AccessDenied({
  permission,
  title = 'Restricted by role',
  description = 'Your current role permissions do not grant access to this section.',
}: {
  permission?: string;
  title?: string;
  description?: string;
}) {
  return (
    <Card className="mx-auto my-8 max-w-md text-center">
      <h2 className="studio-heading text-base font-semibold text-[#111827]">{title}</h2>
      <p className="mt-1.5 text-sm text-[#52525B]">{description}</p>
      {permission ? (
        <p className="mt-3 inline-block rounded border border-[#E5E5E0] bg-[#F7F7F5] px-2 py-1 font-mono text-[11px] text-[#52525B]">
          Requires: {permission}
        </p>
      ) : null}
    </Card>
  );
}

export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3 rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-sm text-[#991B1B]">
      <span>{message}</span>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} className="text-[#991B1B]/80 hover:text-[#991B1B]">
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
