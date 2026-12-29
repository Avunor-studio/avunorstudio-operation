export interface GeminiFunctionCallPart {
  functionCall: {
    name: string;
    args: Record<string, unknown>;
  };
  thoughtSignature?: string;
}

export interface GeminiFunctionResponsePart {
  functionResponse: {
    name: string;
    response: Record<string, unknown>;
  };
}

export interface GeminiTextPart {
  text: string;
  thoughtSignature?: string;
}

export type GeminiPart = GeminiTextPart | GeminiFunctionCallPart | GeminiFunctionResponsePart;

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface GeminiCallResult {
  text: string;
  functionCalls: Array<{ name: string; args: Record<string, unknown> }>;
  rawParts: GeminiPart[];
}

interface GeminiErrorDetail {
  reason?: string;
  message?: string;
}

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      role?: string;
      parts?: Array<{
        text?: string;
        thought?: boolean;
        thoughtSignature?: string;
        functionCall?: {
          name?: string;
          args?: Record<string, unknown>;
        };
      }>;
    };
    finishReason?: string;
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: GeminiErrorDetail[];
  };
}

const UNSUPPORTED_GEMINI_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$defs',
  'definitions',
  'additionalProperties',
  'default',
  'examples',
]);

/**
 * Recursively strips JSON Schema keywords rejected by Gemini v1beta
 * `functionDeclarations.parameters` (OpenAPI 3.0 subset).
 */
export function sanitizeGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_GEMINI_SCHEMA_KEYS.has(key)) {
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const cleanedProps: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value as Record<string, unknown>)) {
        if (propVal && typeof propVal === 'object' && !Array.isArray(propVal)) {
          cleanedProps[propKey] = sanitizeGeminiSchema(propVal as Record<string, unknown>);
        } else {
          cleanedProps[propKey] = propVal;
        }
      }
      result.properties = cleanedProps;
    } else if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
      result.items = sanitizeGeminiSchema(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeGeminiSchema(item as Record<string, unknown>)
          : item,
      );
    } else if (value && typeof value === 'object') {
      result[key] = sanitizeGeminiSchema(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function formatGeminiHttpError(status: number, errText: string): string {
  try {
    const parsed = JSON.parse(errText) as {
      error?: {
        message?: string;
        status?: string;
        details?: GeminiErrorDetail[];
      };
    };
    const err = parsed.error;
    if (err?.message) {
      const reasons = (err.details ?? [])
        .map((d) => d.reason)
        .filter((r): r is string => Boolean(r));
      const reasonSuffix = reasons.length > 0 ? ` [${reasons.join(', ')}]` : '';
      const statusSuffix = err.status ? ` (${err.status})` : '';
      return `Gemini API HTTP ${status}${statusSuffix}: ${err.message}${reasonSuffix}`.slice(0, 600);
    }
  } catch {
    // Non-JSON response body
  }
  return `Gemini API HTTP ${status}: ${errText.slice(0, 500)}`;
}

/**
 * Calls the official Google Gemini REST API using an OAuth 2.0 Bearer access token
 * (Option A — never uses a static `?key=` query parameter).
 */
export async function callGeminiWithOAuth(params: {
  accessToken: string;
  model: string;
  systemPrompt: string;
  contents: GeminiContent[];
  functionDeclarations: GeminiFunctionDeclaration[];
  userProject?: string;
}): Promise<GeminiCallResult> {
  const safeModel = encodeURIComponent(params.model.trim() || 'gemini-2.5-flash');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;

  const body: Record<string, unknown> = {
    systemInstruction: {
      parts: [{ text: params.systemPrompt }],
    },
    contents: params.contents,
    generationConfig: {
      temperature: 0.2,
    },
  };

  if (params.functionDeclarations.length > 0) {
    body.tools = [
      {
        functionDeclarations: params.functionDeclarations.map((decl) => ({
          name: decl.name,
          description: decl.description,
          parameters: sanitizeGeminiSchema(decl.parameters),
        })),
      },
    ];
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
  };
  if (params.userProject?.trim()) {
    headers['x-goog-user-project'] = params.userProject.trim();
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(formatGeminiHttpError(response.status, errText));
  }

  const data = (await response.json()) as GeminiApiResponse;
  if (data.error?.message) {
    throw new Error(`Gemini API error: ${data.error.message}`);
  }

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textChunks: string[] = [];
  const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const rawParts: GeminiPart[] = [];

  for (const part of parts) {
    if (part.thought === true) {
      continue;
    }
    if (typeof part.text === 'string' && part.text.length > 0) {
      textChunks.push(part.text);
      rawParts.push(
        part.thoughtSignature
          ? { text: part.text, thoughtSignature: part.thoughtSignature }
          : { text: part.text },
      );
    }
    if (part.functionCall?.name) {
      const args =
        part.functionCall.args && typeof part.functionCall.args === 'object'
          ? part.functionCall.args
          : {};
      functionCalls.push({ name: part.functionCall.name, args });
      rawParts.push(
        part.thoughtSignature
          ? {
              functionCall: {
                name: part.functionCall.name,
                args,
              },
              thoughtSignature: part.thoughtSignature,
            }
          : {
              functionCall: {
                name: part.functionCall.name,
                args,
              },
            },
      );
    }
  }

  return {
    text: textChunks.join('\n').trim(),
    functionCalls,
    rawParts,
  };
}
