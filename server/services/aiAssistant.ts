import { fetchWithTimeout } from '../security/authGuard.js';
import type { EdgeEnv, NetworkKey } from '../types.js';

export interface AiDraftParams {
  prompt: string;
  network: NetworkKey;
  language: string;
  tone: string;
  targetAudience: string;
  brandVoice: string;
  bannedWords: string;
}

export interface AiDraftResult {
  generatedCopy: string;
  suggestedHashtags: string[];
  suggestedTime: string;
  appliedBrandVoice: string;
  provider: 'workers-ai' | 'gemini' | 'openai' | 'structured-fallback';
}

const DEFAULT_OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export function resolveOpenAiChatCompletionsUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim();
  if (!raw) return DEFAULT_OPENAI_CHAT_COMPLETIONS_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return DEFAULT_OPENAI_CHAT_COMPLETIONS_URL;
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return DEFAULT_OPENAI_CHAT_COMPLETIONS_URL;
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath.endsWith('/chat/completions')) {
    return `${parsed.origin}${normalizedPath}`;
  }
  if (!normalizedPath) {
    return `${parsed.origin}/v1/chat/completions`;
  }
  return `${parsed.origin}${normalizedPath}/chat/completions`;
}

export function resolveOpenAiModel(model?: string): string {
  const trimmed = model?.trim();
  return trimmed ? trimmed : DEFAULT_OPENAI_MODEL;
}

export function resolveOpenAiReasoningEffort(effort?: string): string | undefined {
  const normalized = effort?.trim().toLowerCase();
  if (
    normalized === 'none' ||
    normalized === 'minimal' ||
    normalized === 'low' ||
    normalized === 'medium' ||
    normalized === 'high'
  ) {
    return normalized;
  }
  return undefined;
}

export function extractOpenAiMessageText(payload: unknown): string | null {
  const content = (
    payload as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
        };
      }>;
    } | null
  )?.choices?.[0]?.message?.content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    return trimmed || null;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
    return joined || null;
  }
  return null;
}

function nextOptimalScheduleSlot(): string {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setUTCHours(11, 0, 0, 0); // 18:00 WIB (Asia/Jakarta)
  return d.toISOString();
}

function sanitizeBannedWords(text: string, bannedCsv: string): string {
  if (!bannedCsv.trim()) return text;
  const banned = bannedCsv
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean);
  let output = text;
  for (const word of banned) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    output = output.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), '').replace(/\s{2,}/g, ' ');
  }
  return output.trim();
}

function buildSystemInstruction(params: AiDraftParams): string {
  const langMap: Record<string, string> = {
    id: 'Indonesian',
    en: 'English',
    es: 'Spanish',
    fr: 'French',
    de: 'German'
  };
  const langName = langMap[params.language] || params.language || 'Indonesian';
  return [
    `Write a ready-to-publish ${params.network} post in ${langName}.`,
    `Tone: ${params.tone || 'Clear and direct'}.`,
    params.targetAudience ? `Target audience: ${params.targetAudience}.` : '',
    params.brandVoice ? `Editorial guidelines: ${params.brandVoice}.` : '',
    params.bannedWords ? `Never use these words: ${params.bannedWords}.` : '',
    'Never use em dashes. Return plain caption text only without surrounding quotes or markdown headings.'
  ]
    .filter(Boolean)
    .join(' ');
}

function extractHashtags(copy: string, network: string): { cleanCopy: string; tags: string[] } {
  const found = copy.match(/#[a-zA-Z0-9_]+/g) ?? [];
  if (found.length > 0) {
    return {
      cleanCopy: copy.replace(/#[a-zA-Z0-9_]+/g, '').replace(/\s{2,}/g, ' ').trim(),
      tags: Array.from(new Set(found)).slice(0, 5)
    };
  }
  return {
    cleanCopy: copy.trim(),
    tags: [`#${network}`, '#contentstrategy', '#socialanalytics']
  };
}

export async function generateSocialPostDraft(
  env: EdgeEnv | undefined,
  params: AiDraftParams
): Promise<AiDraftResult> {
  const systemInstruction = buildSystemInstruction(params);
  const suggestedTime = nextOptimalScheduleSlot();

  // 1. Cloudflare Workers AI
  if (env?.AI) {
    try {
      const raw = (await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: params.prompt.trim() }
        ],
        max_tokens: 280
      })) as { response?: string };
      if (raw?.response?.trim()) {
        const filtered = sanitizeBannedWords(raw.response.replace(/\u2014/g, ','), params.bannedWords);
        const { cleanCopy, tags } = extractHashtags(filtered, params.network);
        return {
          generatedCopy: cleanCopy,
          suggestedHashtags: tags,
          suggestedTime,
          appliedBrandVoice: params.brandVoice,
          provider: 'workers-ai'
        };
      }
    } catch {
      // Fall through to external API keys or structured builder
    }
  }

  // 2. Gemini API
  if (env?.GEMINI_API_KEY) {
    try {
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts: [{ text: params.prompt.trim() }] }]
          })
        },
        12000
      );
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text?.trim()) {
          const filtered = sanitizeBannedWords(text.replace(/\u2014/g, ','), params.bannedWords);
          const { cleanCopy, tags } = extractHashtags(filtered, params.network);
          return {
            generatedCopy: cleanCopy,
            suggestedHashtags: tags,
            suggestedTime,
            appliedBrandVoice: params.brandVoice,
            provider: 'gemini'
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 3. OpenAI-compatible API (OpenAI, SumoPod, etc.)
  if (env?.OPENAI_API_KEY) {
    try {
      const endpoint = resolveOpenAiChatCompletionsUrl(env.OPENAI_BASE_URL);
      const model = resolveOpenAiModel(env.OPENAI_MODEL);
      const reasoningEffort = resolveOpenAiReasoningEffort(env.OPENAI_REASONING_EFFORT);
      const requestBody: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: params.prompt.trim() }
        ],
        max_tokens: 1024
      };
      if (reasoningEffort) {
        requestBody.reasoning_effort = reasoningEffort;
      }
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      }, 20000);
      if (res.ok) {
        const data = await res.json();
        const text = extractOpenAiMessageText(data);
        if (text) {
          const filtered = sanitizeBannedWords(text.replace(/\u2014/g, ','), params.bannedWords);
          const { cleanCopy, tags } = extractHashtags(filtered, params.network);
          return {
            generatedCopy: cleanCopy,
            suggestedHashtags: tags,
            suggestedTime,
            appliedBrandVoice: params.brandVoice,
            provider: 'openai'
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 4. Structured deterministic fallback when no AI provider binding is configured yet
  const rawTopic = sanitizeBannedWords(params.prompt.trim().replace(/\u2014/g, ','), params.bannedWords);
  const audienceLine = params.targetAudience ? ` (${params.targetAudience})` : '';
  const generatedCopy =
    params.language === 'id'
      ? `${rawTopic}${audienceLine}. Simak pembaruan lengkap dan bagikan tanggapan Anda di kolom komentar.`
      : `${rawTopic}${audienceLine}. Read the full update and share your perspective in the comments.`;

  return {
    generatedCopy,
    suggestedHashtags: [`#${params.network}`, '#contentops', '#voution'],
    suggestedTime,
    appliedBrandVoice: params.brandVoice,
    provider: 'structured-fallback'
  };
}
