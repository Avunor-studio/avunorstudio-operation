export const DEV_ROLE_STORAGE_KEY = 'avunor_ops_dev_role';

export type TokenGetter = () => Promise<string | null>;

let registeredTokenGetter: TokenGetter | null = null;

export function registerTokenGetter(getter: TokenGetter | null): void {
  registeredTokenGetter = getter;
}

export function getStoredDevRole(): string | null {
  try {
    return window.sessionStorage.getItem(DEV_ROLE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredDevRole(role: string | null): void {
  try {
    if (role) {
      window.sessionStorage.setItem(DEV_ROLE_STORAGE_KEY, role);
    } else {
      window.sessionStorage.removeItem(DEV_ROLE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

export class ApiError extends Error {
  status: number;
  details: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

async function buildAuthHeaders(extra?: HeadersInit, skipAuth = false): Promise<Headers> {
  const headers = new Headers(extra);
  if (skipAuth) return headers;

  if (registeredTokenGetter) {
    try {
      const token = await registeredTokenGetter();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // Proceed without token if getter fails
    }
  }

  const devRole = getStoredDevRole();
  if (devRole) {
    headers.set('X-Dev-Role', devRole);
  }

  return headers;
}

export interface ApiFetchOptions extends RequestInit {
  skipAuth?: boolean;
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { skipAuth = false, headers: rawHeaders, body, ...rest } = options;
  const headers = await buildAuthHeaders(rawHeaders, skipAuth);

  if (body && !(body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...rest,
    headers,
    body,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let details: unknown = undefined;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        const json = (await response.json()) as { error?: string; message?: string; details?: unknown };
        message = json.error ?? json.message ?? message;
        details = json.details ?? json;
      } catch {
        // Fallback message
      }
    } else {
      try {
        const text = await response.text();
        if (text) message = text.slice(0, 240);
      } catch {
        // Fallback message
      }
    }
    throw new ApiError(message, response.status, details);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return (await response.text()) as unknown as T;
  }

  return (await response.json()) as T;
}

export async function downloadBlob(path: string, filename: string, skipAuth = false): Promise<void> {
  const headers = await buildAuthHeaders(undefined, skipAuth);
  const response = await fetch(path, { headers });
  if (!response.ok) {
    let message = `Download failed (${response.status})`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      message = json.error ?? json.message ?? message;
    } catch {
      // Ignore parse errors
    }
    throw new ApiError(message, response.status);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const safeFilename = filename.replace(/[^A-Za-z0-9._-]/g, '-');
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export type AgentSSEEvent =
  | { event: 'text_delta'; data: { text?: string; delta?: string } | string }
  | { event: 'tool_start'; data: { toolName?: string; name?: string; args?: Record<string, unknown> } }
  | { event: 'tool_result'; data: { toolName?: string; name?: string; ok?: boolean; summary?: string; result?: unknown } }
  | { event: 'approval_required'; data: Record<string, unknown> }
  | { event: 'done'; data: Record<string, unknown> }
  | { event: 'error'; data: { error?: string; message?: string } | string };

function parseSseData(raw: string): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function streamAgentMessage(
  threadId: string,
  message: string,
  onEvent: (event: AgentSSEEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });

  const response = await fetch(`/api/v1/agent/threads/${encodeURIComponent(threadId)}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message }),
    signal,
  });

  if (!response.ok) {
    let errText = `Agent request failed (${response.status})`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      errText = json.error ?? json.message ?? errText;
    } catch {
      // Ignore
    }
    throw new ApiError(errText, response.status);
  }

  if (!response.body) {
    throw new ApiError('Streaming response body missing', 500);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of trimmed.split(/\r?\n/)) {
      if (rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const parsed = parseSseData(dataLines.join('\n'));

    switch (eventName) {
      case 'text_delta':
      case 'tool_start':
      case 'tool_result':
      case 'approval_required':
      case 'done':
      case 'error':
        onEvent({ event: eventName, data: parsed } as AgentSSEEvent);
        break;
      default:
        if (typeof parsed === 'object' && parsed !== null && 'delta' in parsed) {
          onEvent({ event: 'text_delta', data: parsed as { delta?: string } });
        }
        break;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      dispatchBlock(part);
    }
  }

  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}

export function extractList<T>(payload: T[] | Record<string, unknown>, key: string): T[] {
  if (Array.isArray(payload)) return payload;
  const candidate = payload[key];
  return Array.isArray(candidate) ? (candidate as T[]) : [];
}
