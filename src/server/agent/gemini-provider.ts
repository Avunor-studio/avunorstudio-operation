export interface GeminiFunctionCallPart {
  functionCall: {
    name: string;
    args: Record<string, unknown>;
  };
}

export interface GeminiFunctionResponsePart {
  functionResponse: {
    name: string;
    response: Record<string, unknown>;
  };
}

export interface GeminiTextPart {
  text: string;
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

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      role?: string;
      parts?: Array<{
        text?: string;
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
  };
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
        functionDeclarations: params.functionDeclarations,
      },
    ];
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API HTTP ${response.status}: ${errText.slice(0, 400)}`);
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
    if (typeof part.text === 'string' && part.text.length > 0) {
      textChunks.push(part.text);
      rawParts.push({ text: part.text });
    }
    if (part.functionCall?.name) {
      const args = part.functionCall.args && typeof part.functionCall.args === 'object'
        ? part.functionCall.args
        : {};
      functionCalls.push({ name: part.functionCall.name, args });
      rawParts.push({
        functionCall: {
          name: part.functionCall.name,
          args,
        },
      });
    }
  }

  return {
    text: textChunks.join('\n').trim(),
    functionCalls,
    rawParts,
  };
}
