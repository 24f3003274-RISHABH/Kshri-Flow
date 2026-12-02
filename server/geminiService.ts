import { GoogleGenAI, Type, type Content, type FunctionDeclaration, type Schema } from '@google/genai';
import { store } from './storageAdapter';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Enforce valid modern Gemini models from skill spec
const ALLOWED_TEXT_MODELS = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

function resolveModelName(requested?: string): string {
  if (requested && ALLOWED_TEXT_MODELS.has(requested)) {
    return requested;
  }
  return 'gemini-4-hydrogen';
}

function mapJsonSchemaType(typeStr?: string): Type {
  switch ((typeStr || 'STRING').toUpperCase()) {
    case 'OBJECT':
      return Type.OBJECT;
    case 'ARRAY':
      return Type.ARRAY;
    case 'NUMBER':
      return Type.NUMBER;
    case 'INTEGER':
      return Type.INTEGER;
    case 'BOOLEAN':
      return Type.BOOLEAN;
    default:
      return Type.STRING;
  }
}

/**
 * Converts a standard JSON Schema (from MCP Tool inputSchema or User Response Schema)
 * into a `@google/genai` Schema object.
 */
export function convertToGenAiSchema(raw: Record<string, unknown> | undefined): Schema {
  if (!raw || typeof raw !== 'object') {
    return {
      type: Type.OBJECT,
      properties: {
        input: { type: Type.STRING, description: 'Tool input payload' },
      },
    };
  }

  const rawType = typeof raw.type === 'string' ? raw.type : 'OBJECT';
  const mappedType = mapJsonSchemaType(rawType);
  const schema: Schema = {
    type: mappedType,
    description: typeof raw.description === 'string' ? raw.description : undefined,
  };

  if (Array.isArray(raw.enum)) {
    schema.enum = raw.enum.map(String);
  }

  if (mappedType === Type.OBJECT) {
    const props = (raw.properties as Record<string, Record<string, unknown>>) || {};
    const mappedProps: Record<string, Schema> = {};
    for (const [k, v] of Object.entries(props)) {
      mappedProps[k] = convertToGenAiSchema(v);
    }
    if (Object.keys(mappedProps).length === 0) {
      mappedProps.value = { type: Type.STRING, description: 'Optional argument value' };
    }
    schema.properties = mappedProps;
    if (Array.isArray(raw.required) && raw.required.length > 0) {
      schema.required = raw.required.map(String).filter((k) => k in mappedProps);
    }
  } else if (mappedType === Type.ARRAY) {
    schema.items = convertToGenAiSchema((raw.items as Record<string, unknown>) || { type: 'STRING' });
  }

  return schema;
}

export interface AgentToolBinding {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  serverUrl?: string;
  invoke: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface GeminiAgentResult {
  text: string;
  parsedJson?: Record<string, unknown>;
  toolCalls: Array<{
    toolName: string;
    serverUrl?: string;
    args: Record<string, unknown>;
    result: unknown;
    durationMs: number;
  }>;
  model: string;
}

/**
 * Executes a full multi-turn Gemini AI Agent with:
 * - Conversation Window Memory
 * - Autonomous MCP Client Tool-Calling Loop
 * - Optional Structured JSON Output Schema enforcement
 */
export async function runGeminiAgent(params: {
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  memorySessionKey?: string;
  memoryWindow?: number;
  enforceJsonSchema?: boolean;
  responseSchemaRaw?: Record<string, unknown>;
  tools?: AgentToolBinding[];
  maxToolIterations?: number;
}): Promise<GeminiAgentResult> {
  const ai = getGeminiClient();
  const model = resolveModelName(params.model);
  const maxIter = Math.min(Math.max(params.maxToolIterations || 5, 1), 8);
  const toolBindings = params.tools || [];
  const toolMap = new Map<string, AgentToolBinding>();

  const functionDeclarations: FunctionDeclaration[] = toolBindings.map((t) => {
    const safeName = t.name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 60);
    toolMap.set(safeName, t);
    return {
      name: safeName,
      description: t.description || `Invoke MCP tool ${t.name}`,
      parameters: convertToGenAiSchema(t.inputSchema),
    };
  });

  // Load conversation window memory
  const contents: Content[] = [];
  if (params.memorySessionKey && (params.memoryWindow ?? 0) > 0) {
    const history = store.getChatMemory(params.memorySessionKey, params.memoryWindow || 8);
    for (const turn of history) {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
  }
  contents.push({
    role: 'user',
    parts: [{ text: params.userPrompt }],
  });

  const executedToolCalls: GeminiAgentResult['toolCalls'] = [];
  let finalText = '';

  for (let step = 0; step < maxIter; step++) {
    const hasTools = functionDeclarations.length > 0;
    const config: Record<string, unknown> = {
      systemInstruction: params.systemPrompt,
    };

    if (hasTools) {
      config.tools = [{ functionDeclarations }];
    }

    // Apply structured JSON output on non-tool pass or final formatting pass
    if (params.enforceJsonSchema && !hasTools && params.responseSchemaRaw) {
      config.responseMimeType = 'application/json';
      config.responseSchema = convertToGenAiSchema(params.responseSchemaRaw);
    }

    const response = await ai.models.generateContent({
      model,
      contents,
      config,
    });

    const fCalls = response.functionCalls;
    if (fCalls && fCalls.length > 0) {
      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        contents.push(modelContent);
      }

      const responseParts: Array<{
        functionResponse: { id?: string; name: string; response: Record<string, unknown> };
      }> = [];

      for (const call of fCalls) {
        const toolName = call.name || '';
        const binding = toolMap.get(toolName);
        const args = (call.args || {}) as Record<string, unknown>;
        const tStart = Date.now();
        let toolOutput: unknown;
        try {
          if (!binding) {
            toolOutput = { error: `Unknown tool "${toolName}"` };
          } else {
            toolOutput = await binding.invoke(args);
          }
        } catch (err) {
          toolOutput = { error: err instanceof Error ? err.message : String(err) };
        }
        const durationMs = Date.now() - tStart;

        executedToolCalls.push({
          toolName: binding?.name || toolName,
          serverUrl: binding?.serverUrl,
          args,
          result: toolOutput,
          durationMs,
        });

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: {
              result: toolOutput,
            },
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
      continue;
    }

    finalText = (response.text ?? '').trim();
    break;
  }

  // If both MCP tools and enforceJsonSchema were enabled, run a strict final JSON structuring pass
  let parsedJson: Record<string, unknown> | undefined;
  if (params.enforceJsonSchema && params.responseSchemaRaw) {
    if (functionDeclarations.length > 0) {
      const structuredResp = await ai.models.generateContent({
        model,
        contents: [
          ...contents,
          { role: 'model', parts: [{ text: finalText || '{}' }] },
          {
            role: 'user',
            parts: [{ text: 'Format the final answer strictly matching the required JSON schema.' }],
          },
        ],
        config: {
          systemInstruction: params.systemPrompt,
          responseMimeType: 'application/json',
          responseSchema: convertToGenAiSchema(params.responseSchemaRaw),
        },
      });
      finalText = (structuredResp.text ?? '{}').trim();
    }
    try {
      parsedJson = JSON.parse(finalText) as Record<string, unknown>;
    } catch {
      parsedJson = { rawOutput: finalText };
    }
  }

  // Update Conversation Window Memory
  if (params.memorySessionKey && (params.memoryWindow ?? 0) > 0) {
    const now = new Date().toISOString();
    store.appendChatMemory(
      params.memorySessionKey,
      { role: 'user', text: params.userPrompt, timestamp: now },
      params.memoryWindow || 8
    );
    store.appendChatMemory(
      params.memorySessionKey,
      { role: 'model', text: finalText, timestamp: now },
      params.memoryWindow || 8
    );
  }

  return {
    text: finalText,
    parsedJson,
    toolCalls: executedToolCalls,
    model,
  };
}

export async function runGeminiLlmChain(params: {
  model?: string;
  taskMode: 'generate' | 'classify' | 'summarize';
  prompt: string;
  categories?: string;
}): Promise<Record<string, unknown>> {
  const ai = getGeminiClient();
  const model = resolveModelName(params.model);

  if (params.taskMode === 'classify') {
    const catList = (params.categories || 'general, urgent, support')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const response = await ai.models.generateContent({
      model,
      contents: params.prompt,
      config: {
        systemInstruction: `Classify the input into one of these exact categories: ${catList.join(', ')}.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            category: { type: Type.STRING, description: `One of: ${catList.join(', ')}` },
            confidence: { type: Type.NUMBER, description: 'Confidence score between 0 and 1' },
            rationale: { type: Type.STRING, description: 'Brief explanation' },
          },
          required: ['category', 'confidence', 'rationale'],
        },
      },
    });
    const text = (response.text ?? '{}').trim();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { category: catList[0] || 'general', raw: text };
    }
  }

  if (params.taskMode === 'summarize') {
    const response = await ai.models.generateContent({
      model,
      contents: params.prompt,
      config: {
        systemInstruction: 'Produce a crisp executive summary with key bullet takeaways.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING, description: 'Executive summary' },
            keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['summary', 'keyPoints'],
        },
      },
    });
    const text = (response.text ?? '{}').trim();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { summary: text, keyPoints: [] };
    }
  }

  const response = await ai.models.generateContent({
    model,
    contents: params.prompt,
  });
  return { output: (response.text ?? '').trim(), model };
}

export async function embedTextGemini(texts: string[]): Promise<number[][]> {
  const ai = getGeminiClient();
  const result = await ai.models.embedContent({
    model: 'gemini-embedding-2',
    contents: texts,
  });
  return (result.embeddings || []).map((e) => e.values || []);
}
