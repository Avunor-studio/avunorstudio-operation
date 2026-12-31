export interface OpenAIToolCallPayload {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAISystemMessage {
  role: 'system';
  content: string;
}

export interface OpenAIUserMessage {
  role: 'user';
  content: string;
}

export interface OpenAIAssistantMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: OpenAIToolCallPayload[];
}

export interface OpenAIToolMessage {
  role: 'tool';
  tool_call_id: string;
  content: string;
}

export type OpenAIMessage =
  | OpenAISystemMessage
  | OpenAIUserMessage
  | OpenAIAssistantMessage
  | OpenAIToolMessage;

export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OpenAIParsedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface OpenAICallResult {
  text: string;
  toolCalls: OpenAIParsedToolCall[];
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  error?: {
    message?: string;
    type?: string;
    code?: string | null;
  };
}

/**
 * Normalizes OpenAPI-style uppercase JSON Schema types (e.g. "OBJECT", "STRING")
 * into standard lowercase JSON Schema types expected by OpenAI function calling.
 */
export function normalizeJsonSchemaForOpenAI(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') {
      result.type = value.toLowerCase();
    } else if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const cleanedProps: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value as Record<string, unknown>)) {
        if (propVal && typeof propVal === 'object' && !Array.isArray(propVal)) {
          cleanedProps[propKey] = normalizeJsonSchemaForOpenAI(propVal as Record<string, unknown>);
        } else {
          cleanedProps[propKey] = propVal;
        }
      }
      result.properties = cleanedProps;
    } else if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
      result.items = normalizeJsonSchemaForOpenAI(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? normalizeJsonSchemaForOpenAI(item as Record<string, unknown>)
          : item,
      );
    } else if (value && typeof value === 'object') {
      result[key] = normalizeJsonSchemaForOpenAI(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function formatOpenAIHttpError(status: number, errText: string): string {
  try {
    const parsed = JSON.parse(errText) as {
      error?: {
        message?: string;
        type?: string;
        code?: string | null;
      };
    };
    const err = parsed.error;
    if (err?.message) {
      const tags = [err.type, err.code].filter((v): v is string => typeof v === 'string' && v.length > 0);
      const tagSuffix = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
      return `OpenAI API HTTP ${status}: ${err.message}${tagSuffix}`.slice(0, 600);
    }
  } catch {
    // Non-JSON response body
  }
  return `OpenAI API HTTP ${status}: ${errText.slice(0, 500)}`;
}

function parseToolArguments(rawArgs: string | undefined): Record<string, unknown> {
  if (!rawArgs || rawArgs.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(rawArgs) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function supportsCustomTemperature(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return !(
    normalized.startsWith('o1') ||
    normalized.startsWith('o3') ||
    normalized.startsWith('o4') ||
    normalized.startsWith('gpt-5')
  );
}

/**
 * Calls the official OpenAI Chat Completions API using a ChatGPT OAuth 2.0 Bearer access token.
 */
export async function callOpenAIWithOAuth(params: {
  accessToken: string;
  model: string;
  messages: OpenAIMessage[];
  tools: OpenAIToolDefinition[];
}): Promise<OpenAICallResult> {
  const model = params.model.trim() || 'gpt-4.1-mini';
  const body: Record<string, unknown> = {
    model,
    messages: params.messages,
  };

  if (supportsCustomTemperature(model)) {
    body.temperature = 0.2;
  }

  if (params.tools.length > 0) {
    body.tools = params.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: normalizeJsonSchemaForOpenAI(tool.function.parameters),
      },
    }));
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(formatOpenAIHttpError(response.status, errText));
  }

  const data = (await response.json()) as OpenAIChatCompletionResponse;
  if (data.error?.message) {
    throw new Error(`OpenAI API error: ${data.error.message}`);
  }

  const message = data.choices?.[0]?.message;
  const text = typeof message?.content === 'string' ? message.content.trim() : '';
  const toolCalls: OpenAIParsedToolCall[] = [];

  if (Array.isArray(message?.tool_calls)) {
    for (let i = 0; i < message.tool_calls.length; i++) {
      const call = message.tool_calls[i];
      if (!call?.function?.name) continue;
      toolCalls.push({
        id: call.id || `call_${i}`,
        name: call.function.name,
        args: parseToolArguments(call.function.arguments),
      });
    }
  }

  return { text, toolCalls };
}
