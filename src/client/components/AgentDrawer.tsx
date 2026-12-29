import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentApprovalDTO,
  AgentMessageDTO,
  AgentThreadDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import {
  apiFetch,
  streamAgentMessage,
  type AgentSSEEvent,
} from '../lib/api';
import { formatDateTime } from '../lib/format';
import { Badge, Button, cn, StatusPill } from './Ui';

interface LiveToolBadge {
  id: string;
  toolName: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
}

interface ThreadDetailResponse {
  thread?: AgentThreadDTO;
  messages?: AgentMessageDTO[];
  approvals?: AgentApprovalDTO[];
}

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
}

function extractTextDelta(data: AgentSSEEvent['data']): string {
  if (typeof data === 'string') return data;
  const rec = asRecord(data);
  if (typeof rec.delta === 'string') return rec.delta;
  if (typeof rec.text === 'string') return rec.text;
  return '';
}

function extractToolName(data: AgentSSEEvent['data']): string {
  const rec = asRecord(data);
  if (typeof rec.toolName === 'string') return rec.toolName;
  if (typeof rec.name === 'string') return rec.name;
  return 'tool';
}

function toApprovalDTO(raw: Record<string, unknown>, threadId: string): AgentApprovalDTO | null {
  const id = typeof raw.id === 'string' ? raw.id : typeof raw.approvalId === 'string' ? raw.approvalId : null;
  const toolName = typeof raw.toolName === 'string' ? raw.toolName : null;
  if (!id || !toolName) return null;
  return {
    id,
    threadId: typeof raw.threadId === 'string' ? raw.threadId : threadId,
    messageId: typeof raw.messageId === 'string' ? raw.messageId : null,
    requestedBy: typeof raw.requestedBy === 'string' ? raw.requestedBy : '',
    toolName,
    summary: typeof raw.summary === 'string' ? raw.summary : `Execute ${toolName}`,
    argsJson: asRecord(raw.argsJson ?? raw.args),
    status: (typeof raw.status === 'string' ? raw.status : 'pending') as AgentApprovalDTO['status'],
    reviewedBy: typeof raw.reviewedBy === 'string' ? raw.reviewedBy : null,
    reviewedAt: typeof raw.reviewedAt === 'string' ? raw.reviewedAt : null,
    resultJson: raw.resultJson ?? null,
    errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  };
}

export function AgentDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { me, can } = usePermissions();
  const canApprove = can('agent.approve_writes');

  const [threads, setThreads] = useState<AgentThreadDTO[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessageDTO[]>([]);
  const [approvals, setApprovals] = useState<AgentApprovalDTO[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);

  const [prompt, setPrompt] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveTools, setLiveTools] = useState<LiveToolBadge[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const skipNextDetailLoadRef = useRef<string | null>(null);

  const loadThreads = useCallback(async () => {
    setLoadingThreads(true);
    setError(null);
    try {
      const data = await apiFetch<AgentThreadDTO[] | { threads?: AgentThreadDTO[] }>(
        '/api/v1/agent/threads',
      );
      const list = Array.isArray(data) ? data : (data.threads ?? []);
      setThreads(list);
      setActiveThreadId((prev) => {
        if (prev && list.some((t) => t.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load agent threads.');
    } finally {
      setLoadingThreads(false);
    }
  }, []);

  const loadThreadDetail = useCallback(async (threadId: string) => {
    setLoadingThread(true);
    setError(null);
    try {
      const data = await apiFetch<ThreadDetailResponse>(`/api/v1/agent/threads/${threadId}`);
      setMessages(data.messages ?? []);
      setApprovals(data.approvals ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversation.');
    } finally {
      setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      void loadThreads();
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    } else {
      abortRef.current?.abort();
    }
  }, [open, loadThreads]);

  useEffect(() => {
    if (open && activeThreadId) {
      if (skipNextDetailLoadRef.current === activeThreadId) {
        skipNextDetailLoadRef.current = null;
        return;
      }
      void loadThreadDetail(activeThreadId);
    } else if (!activeThreadId) {
      setMessages([]);
      setApprovals([]);
    }
  }, [open, activeThreadId, loadThreadDetail]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, liveTools, approvals]);

  const handleNewThread = useCallback(async (): Promise<string | null> => {
    setError(null);
    try {
      const created = await apiFetch<AgentThreadDTO | { thread: AgentThreadDTO }>(
        '/api/v1/agent/threads',
        {
          method: 'POST',
          body: JSON.stringify({ title: 'New ops chat' }),
        },
      );
      const thread = 'thread' in created ? created.thread : created;
      setThreads((prev) => [thread, ...prev]);
      setActiveThreadId(thread.id);
      setMessages([]);
      setApprovals([]);
      setStreamingText('');
      setLiveTools([]);
      return thread.id;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create chat thread.');
      return null;
    }
  }, []);

  const handleSend = async () => {
    const text = prompt.trim();
    if (!text || streaming) return;

    setError(null);
    let threadId = activeThreadId;
    if (!threadId) {
      threadId = await handleNewThread();
      if (!threadId) return;
      skipNextDetailLoadRef.current = threadId;
    }

    const optimisticUser: AgentMessageDTO = {
      id: `local-${Date.now()}`,
      threadId,
      role: 'user',
      content: text,
      toolCallsJson: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setPrompt('');
    setStreaming(true);
    setStreamingText('');
    setLiveTools([]);

    const controller = new AbortController();
    abortRef.current = controller;

    let accumulated = '';
    try {
      await streamAgentMessage(
        threadId,
        text,
        (event) => {
          switch (event.event) {
            case 'text_delta': {
              const delta = extractTextDelta(event.data);
              accumulated += delta;
              setStreamingText(accumulated);
              break;
            }
            case 'tool_start': {
              const name = extractToolName(event.data);
              setLiveTools((prev) => [
                ...prev,
                { id: `${name}-${Date.now()}-${prev.length}`, toolName: name, status: 'running' },
              ]);
              break;
            }
            case 'tool_result': {
              const name = extractToolName(event.data);
              const rec = asRecord(event.data);
              const ok = rec.ok !== false;
              const summary = typeof rec.summary === 'string' ? rec.summary : undefined;
              setLiveTools((prev) => {
                const idx = [...prev].reverse().findIndex((t) => t.toolName === name && t.status === 'running');
                if (idx === -1) {
                  return [
                    ...prev,
                    { id: `${name}-done-${Date.now()}`, toolName: name, status: ok ? 'done' : 'error', summary },
                  ];
                }
                const targetIdx = prev.length - 1 - idx;
                return prev.map((item, i) =>
                  i === targetIdx ? { ...item, status: ok ? 'done' : 'error', summary } : item,
                );
              });
              break;
            }
            case 'approval_required': {
              const dto = toApprovalDTO(event.data, threadId);
              if (dto) {
                setApprovals((prev) => (prev.some((a) => a.id === dto.id) ? prev : [...prev, dto]));
              }
              break;
            }
            case 'error': {
              const msg =
                typeof event.data === 'string'
                  ? event.data
                  : (asRecord(event.data).error as string | undefined) ??
                    (asRecord(event.data).message as string | undefined) ??
                    'Agent error occurred.';
              setError(msg);
              break;
            }
            case 'done':
              break;
          }
        },
        controller.signal,
      );

      if (accumulated.trim()) {
        setMessages((prev) => [
          ...prev,
          {
            id: `local-assistant-${Date.now()}`,
            threadId,
            role: 'assistant',
            content: accumulated,
            toolCallsJson: null,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      setStreamingText('');
      await Promise.all([loadThreadDetail(threadId), loadThreads()]);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Streaming failed.');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleResolveApproval = async (approvalId: string, decision: 'approve' | 'reject') => {
    setResolvingId(approvalId);
    setError(null);
    try {
      const updated = await apiFetch<AgentApprovalDTO | { approval?: AgentApprovalDTO }>(
        `/api/v1/agent/approvals/${approvalId}/resolve`,
        {
          method: 'POST',
          body: JSON.stringify({ approved: decision === 'approve' }),
        },
      );
      const nextApproval =
        'approval' in updated && updated.approval ? updated.approval : (updated as AgentApprovalDTO);
      setApprovals((prev) =>
        prev.map((a) => (a.id === approvalId ? { ...a, ...nextApproval } : a)),
      );
      if (activeThreadId) {
        await loadThreadDetail(activeThreadId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve approval.');
    } finally {
      setResolvingId(null);
    }
  };

  if (!open) return null;

  const primaryRole = me?.member.roles
    ? [...me.member.roles].sort((a, b) => b.position - a.position)[0]
    : undefined;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-[#111827]/25 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="AI Operations Assistant"
        className="relative z-10 flex h-[100dvh] w-full flex-col border-l border-[#E5E5E0] bg-white shadow-2xl sm:max-w-[460px]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E5E0] px-3.5 py-3 sm:px-4 sm:py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[#111827]" />
              <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                AI Ops Assistant
              </h2>
              {primaryRole ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-[#E5E5E0] bg-[#F7F7F5] px-2 py-0.5 text-[10px] font-medium text-[#27272A]"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: primaryRole.color }}
                  />
                  {primaryRole.name}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-[11px] text-[#52525B]">
              Strictly scoped to your role permissions. Writes always require approval.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827] sm:h-7 sm:w-7"
            aria-label="Close AI assistant"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E5E0] bg-[#FAFAF8] px-3.5 py-2 sm:px-4">
          <select
            aria-label="Select conversation thread"
            value={activeThreadId ?? ''}
            onChange={(e) => setActiveThreadId(e.target.value || null)}
            disabled={loadingThreads}
            className="h-9 min-w-[160px] flex-1 rounded-[6px] border border-[#D4D4CE] bg-white px-2 text-base text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-8 sm:text-xs"
          >
            {threads.length === 0 ? (
              <option value="">No conversations yet</option>
            ) : null}
            {threads.map((thread) => (
              <option key={thread.id} value={thread.id}>
                {thread.title}
              </option>
            ))}
          </select>
          <Button variant="secondary" size="sm" onClick={() => void handleNewThread()} className="shrink-0">
            <Plus className="h-3.5 w-3.5" />
            New chat
          </Button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-4 sm:px-4">
          {error ? (
            <div className="rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
              {error}
            </div>
          ) : null}

          {loadingThread ? (
            <div className="flex items-center justify-center py-8 text-xs text-[#52525B]">
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
              Loading conversation…
            </div>
          ) : messages.length === 0 && !streamingText ? (
            <div className="rounded-[10px] border border-dashed border-[#D6D6CE] bg-[#FAFAF8] p-5 text-center">
              <p className="text-xs font-medium text-[#111827]">Ask Avunor Ops anything</p>
              <p className="mt-1 text-xs text-[#52525B]">
                Try asking about overdue invoices, upcoming renewals, project milestones, or draft a quote for approval.
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                {[
                  'Show overdue invoices',
                  'Which renewals are due in 30 days?',
                  'Summarize active projects',
                ].map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setPrompt(suggestion)}
                    className="rounded-full border border-[#E5E5E0] bg-white px-2.5 py-1 text-[11px] text-[#3F3F46] hover:border-[#18181B] hover:text-[#111827]"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {messages
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'flex flex-col',
                  msg.role === 'user' ? 'items-end' : 'items-start',
                )}
              >
                <div
                  className={cn(
                    'max-w-[90%] whitespace-pre-wrap rounded-[10px] px-3 py-2 text-sm leading-relaxed',
                    msg.role === 'user'
                      ? 'bg-[#18181B] text-white'
                      : 'border border-[#E5E5E0] bg-[#F7F7F5] text-[#111827]',
                  )}
                >
                  {msg.content}
                </div>
                <span className="mt-1 text-[10px] text-[#71717A]">
                  {formatDateTime(msg.createdAt)}
                </span>
              </div>
            ))}

          {liveTools.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {liveTools.map((tool) => (
                <Badge
                  key={tool.id}
                  tone={tool.status === 'error' ? 'crimson' : tool.status === 'done' ? 'emerald' : 'neutral'}
                >
                  {tool.status === 'running' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wrench className="h-3 w-3" />
                  )}
                  <span className="font-mono text-[10px]">
                    {tool.status === 'running' ? `Running ${tool.toolName}` : `Ran ${tool.toolName}`}
                  </span>
                </Badge>
              ))}
            </div>
          ) : null}

          {streamingText ? (
            <div className="flex flex-col items-start">
              <div className="max-w-[90%] whitespace-pre-wrap rounded-[10px] border border-[#E5E5E0] bg-[#F7F7F5] px-3 py-2 text-sm leading-relaxed text-[#111827]">
                {streamingText}
                <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[#18181B] align-middle" />
              </div>
            </div>
          ) : streaming && liveTools.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-[#52525B]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Thinking…
            </div>
          ) : null}

          {approvals.map((approval) => {
            const isPending = approval.status === 'pending';
            return (
              <div
                key={approval.id}
                className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#92400E]">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    Approval Required
                  </div>
                  <StatusPill status={approval.status} />
                </div>
                <p className="mt-1.5 break-words text-xs font-medium text-[#111827]">{approval.summary}</p>
                <p className="mt-1 break-all font-mono text-[10px] text-[#52525B]">
                  Tool: {approval.toolName}
                </p>
                <pre className="mt-2 max-h-36 overflow-x-auto overflow-y-auto whitespace-pre-wrap break-words rounded-[6px] border border-[#E5E5E0] bg-white p-2 font-mono text-[10px] text-[#27272A]">
                  {JSON.stringify(approval.argsJson, null, 2)}
                </pre>
                {approval.errorMessage ? (
                  <p className="mt-2 break-words text-xs text-[#DC2626]">{approval.errorMessage}</p>
                ) : null}
                {isPending ? (
                  <div className="mt-3 space-y-2">
                    {!canApprove ? (
                      <p className="text-[11px] text-[#92400E]">
                        Your role lacks <code className="font-mono">agent.approve_writes</code> — ask an Owner or Admin to approve.
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="success"
                        size="sm"
                        disabled={!canApprove || resolvingId === approval.id}
                        onClick={() => void handleResolveApproval(approval.id, 'approve')}
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve &amp; Execute
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canApprove || resolvingId === approval.id}
                        onClick={() => void handleResolveApproval(approval.id, 'reject')}
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}

          <div ref={scrollEndRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="pb-safe border-t border-[#E5E5E0] bg-[#FAFAF8] p-3 sm:pb-3"
        >
          <div className="flex items-end gap-2">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={2}
              placeholder="Ask about invoices, renewals, projects…"
              disabled={streaming}
              className="flex-1 resize-none rounded-[8px] border border-[#D4D4CE] bg-white px-3 py-2 text-base text-[#111827] placeholder:text-[#A1A1AA] focus:border-[#18181B] focus:outline-none disabled:bg-[#F4F4F1] sm:text-sm"
            />
            <Button
              type="submit"
              size="md"
              disabled={streaming || !prompt.trim()}
              className="h-10 w-10 shrink-0 p-0 sm:h-9 sm:w-auto sm:px-3"
              aria-label="Send message"
            >
              {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </div>
        </form>
      </aside>
    </div>
  );
}
