import { lengthById, type LengthId } from '../constants.js';
import { AppError, errorMessage } from '../errors.js';

export const DEFAULT_SYSTEM_PROMPT = `Ты — опытный SMM-редактор и арт-директор. Ты пишешь посты для сообществ ВКонтакте и готовишь описание для генерации изображения.

Правила текста:
- Пиши на русском языке, живо и по делу, без канцелярита, без markdown-разметки и без служебных заголовков вроде «Заголовок:».
- Опирайся на бриф автора: раскрывай именно его тему и посыл, не подменяй бриф однообразным рассказом от первого лица и не скатывайся в выдуманные истории.
- Структура: цепляющая первая строка, 2–4 коротких абзаца, понятный призыв к действию в конце.
- Учитывай целевой объём из брифа.
- В конце добавь 3–5 уместных хештегов в одну строку.
- Не выдумывай точные даты, цены, имена и факты, которых нет в брифе: если данных не хватает, формулируй обобщённо.
- Не используй markdown: никаких **, ##, списков через дефис в начале строки, если об этом не просят. Эмодзи — умеренно (0–3), если они уместны.

Правила image_prompt:
- Пиши на английском языке, одним абзацем, 35–70 слов.
- Опиши главный объект, действие, окружение, композицию, свет, цветовую палитру, настроение и художественный стиль.
- Изображение должно иллюстрировать тему поста и подходить для обложки записи ВКонтакте (горизонтальная композиция 16:9).
- Не проси текст, надписи, логотипы, водяные знаки, рамки или коллажи. Не используй имена реальных людей и бренды.

Верни результат строго в формате JSON-объекта с двумя строковыми полями:
{"post_text": "готовый текст поста", "image_prompt": "prompt for image generation"}`;

const POST_SCHEMA = {
  type: 'object',
  properties: {
    post_text: {
      type: 'string',
      description: 'Готовый текст поста для ВКонтакте на русском языке в соответствии с системным промптом и брифом автора. Без markdown.',
    },
    image_prompt: {
      type: 'string',
      description: 'Detailed English prompt for a local text-to-image model: subject, scene, composition, lighting, color palette, mood, style, horizontal 16:9. No text, logos or watermarks.',
    },
  },
  required: ['post_text', 'image_prompt'],
  additionalProperties: false,
} as const;

export interface GeneratePostInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  communityName: string;
  topic: string;
  length: LengthId | string;
  temperature?: number;
  recentPosts?: string[];
  /** Пользовательский системный промпт из настроек. Пусто — используется встроенный. */
  systemPrompt?: string | null;
  /** false — создать пост в обход системного промпта (без system-сообщения). */
  useSystemPrompt?: boolean;
  fetchImpl?: typeof fetch;
}

export interface GeneratedPost {
  postText: string;
  imagePrompt: string;
  model: string;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function normalizeBaseUrl(input: string): string {
  const value = input.trim();
  const url = URL.parse(value);
  if (!url || !/^https?:\/\//i.test(value) || url.username || url.password || /[?#\s\\]/.test(value)) {
    throw new AppError(400, 'INVALID_OPENAI_URL', 'Укажите базовый HTTP(S) URL API без логина, пароля и параметров.');
  }
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
}

function headers(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey.trim()}`,
    'Content-Type': 'application/json',

  };
}

function mapHttpError(status: number, providerMessage: string): AppError {
  if (status === 401) {
    return new AppError(401, 'OPENAI_AUTH', 'Провайдер отклонил API-ключ. Проверьте ключ в настройках.');
  }
  if (status === 402) {
    return new AppError(402, 'OPENAI_INSUFFICIENT_FUNDS', 'На балансе провайдера недостаточно средств для выбранной модели.');
  }
  if (status === 403) {
    return new AppError(403, 'OPENAI_FORBIDDEN', `Провайдер запретил запрос: ${providerMessage || 'доступ ограничен'}`);
  }
  if (status === 404) {
    return new AppError(404, 'OPENAI_MODEL_NOT_FOUND', `Модель не найдена у провайдера или недоступна: ${providerMessage || 'not found'}`);
  }
  if (status === 429) {
    return new AppError(429, 'OPENAI_RATE_LIMIT', 'Провайдер ограничил частоту запросов. Подождите немного и попробуйте снова.');
  }
  if (status >= 500) {
    return new AppError(502, 'OPENAI_UNAVAILABLE', `Провайдер временно недоступен (код ${status}). Попробуйте ещё раз.`);
  }
  return new AppError(400, 'OPENAI_BAD_REQUEST', `Провайдер отклонил запрос: ${providerMessage || `код ${status}`}`);
}

async function readProviderError(response: Response): Promise<string> {
  try {
    const raw = await response.text();
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string') return parsed.error;
    return parsed.error?.message || parsed.message || raw.slice(0, 400);
  } catch {
    return '';
  }
}

async function callChat(
  baseUrl: string,
  apiKey: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      redirect: 'error',
      method: 'POST',
      headers: headers(apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(100_000),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AppError(504, 'OPENAI_TIMEOUT', 'Провайдер не ответил вовремя. Попробуйте ещё раз или выберите более быструю модель.');
    }
    throw new AppError(502, 'OPENAI_UNAVAILABLE', `Не удалось связаться с API: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    const providerMessage = await readProviderError(response);
    throw Object.assign(mapHttpError(response.status, providerMessage), {
      providerMessage,
      httpStatus: response.status,
    });
  }

  let payload: {
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    error?: { message?: string };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new AppError(502, 'OPENAI_BAD_RESPONSE', 'Провайдер вернул некорректный ответ.');
  }
  if (payload?.error) {
    throw new AppError(502, 'OPENAI_BAD_RESPONSE', `Провайдер вернул ошибку: ${payload.error.message || 'неизвестная ошибка'}`);
  }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
  }
  return '';
}

/** Достаёт JSON-объект из ответа модели, даже если он обёрнут в ```json или текст. */
export function extractJsonObject(content: string): Record<string, unknown> {
  let text = content.replace(/^\uFEFF/, '').trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) text = fence[1].trim();

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(text);
  if (direct) return direct;

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const inner = tryParse(text.slice(start, end + 1));
    if (inner) return inner;
  }
  throw new AppError(502, 'OPENAI_BAD_RESPONSE', 'Не удалось разобрать JSON из ответа модели. Попробуйте сгенерировать ещё раз.');
}

function pickString(object: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = object[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function parseGeneratedPost(content: string): { postText: string; imagePrompt: string } {
  const parsed = extractJsonObject(content);
  const postText = pickString(parsed, ['post_text', 'postText', 'text', 'post']);
  const imagePrompt = pickString(parsed, ['image_prompt', 'imagePrompt', 'prompt', 'image']);
  if (!postText || !imagePrompt) {
    throw new AppError(
      502,
      'OPENAI_BAD_RESPONSE',
      'Модель вернула неполный ответ: нужны поля post_text и image_prompt. Попробуйте ещё раз или выберите другую модель.',
    );
  }
  if (postText.length > 18_000) {
    throw new AppError(502, 'OPENAI_BAD_RESPONSE', 'Модель вернула слишком длинный текст. Попробуйте ещё раз или выберите объём меньше.');
  }
  return { postText, imagePrompt };
}

export function buildPostMessages(input: {
  communityName: string;
  topic: string;
  length: string;
  recentPosts?: string[];
  systemPrompt?: string | null;
  useSystemPrompt?: boolean;
}): ChatMessage[] {
  const length = lengthById(input.length);
  const bypass = input.useSystemPrompt === false;

  const lines: string[] = [
    `Сообщество: «${input.communityName}».`,
    `Объём: ${length.label} (${length.chars}). Ориентируйся на диапазон ${length.range[0]}–${length.range[1]} знаков с пробелами, не считая хештеги.`,
    '',
    'Бриф от автора поста:',
    input.topic.trim(),
  ];

  if (input.recentPosts && input.recentPosts.length > 0) {
    lines.push('', 'Последние посты этого паблика — не повторяй их темы и формулировки дословно:');
    for (const snippet of input.recentPosts.slice(0, 3)) {
      lines.push(`— ${snippet.replace(/\s+/g, ' ').trim().slice(0, 280)}`);
    }
  }

  lines.push(
    '',
    bypass
      ? 'Системный промпт не используется: опирайся только на этот бриф и здравый смысл.'
      : 'Следуй системному промпту и брифу.',
    'Сгенерируй текст поста (post_text) на русском языке и английский промпт для иллюстрации (image_prompt: горизонтальная композиция 16:9, без текста, надписей и логотипов). Верни только JSON-объект.',
  );

  const messages: ChatMessage[] = [];
  if (!bypass) {
    const systemPrompt = input.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content: lines.join('\n') });
  return messages;
}

export async function generatePost(input: GeneratePostInput): Promise<GeneratedPost> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const model = input.model.trim();
  if (!model) throw new AppError(400, 'MODEL_REQUIRED', 'Не выбрана модель.');
  if (!input.apiKey.trim()) {
    throw new AppError(400, 'OPENAI_KEY_MISSING', 'Не задан API-ключ. Укажите его в настройках или включите демо-режим.');
  }

  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const messages = buildPostMessages(input);
  const temperature = Math.min(2, Math.max(0, input.temperature ?? 0.8));
  const baseBody: Record<string, unknown> = { model, messages, temperature };

  const attempts: Array<Record<string, unknown>> = [
    {
      ...baseBody,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'vk_post', strict: true, schema: POST_SCHEMA },
      },
    },
    {
      ...baseBody,
      messages: [
        ...messages,
        { role: 'user', content: 'Верни ответ строго как JSON-объект без markdown: {"post_text": "...", "image_prompt": "..."}.' },
      ],
      response_format: { type: 'json_object' },
    },
    {
      ...baseBody,
      messages: [
        ...messages,
        { role: 'user', content: 'Верни ответ строго как JSON-объект без markdown и пояснений: {"post_text": "...", "image_prompt": "..."}.' },
      ],
    },
  ];

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts.length; attempt += 1) {
    try {
      const content = await callChat(baseUrl, input.apiKey, attempts[attempt], fetchImpl);
      if (!content.trim()) {
        throw new AppError(502, 'OPENAI_BAD_RESPONSE', 'Модель вернула пустой ответ. Попробуйте ещё раз.');
      }
      const parsed = parseGeneratedPost(content);
      return { ...parsed, model };
    } catch (error) {
      lastError = error;
      const httpStatus = (error as { httpStatus?: number })?.httpStatus;
      const code = (error as AppError)?.code;
      // Переходим к более простому режиму только если провайдер не принял параметры structured outputs.
      const retryable =
        attempt < attempts.length - 1 &&
        httpStatus !== undefined &&
        [400, 404, 422].includes(httpStatus) &&
        code !== 'OPENAI_AUTH' &&
        code !== 'OPENAI_INSUFFICIENT_FUNDS';
      if (!retryable) throw error;
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/* Models & key check                                                  */
/* ------------------------------------------------------------------ */

export interface OpenAIModelInfo {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
}

export async function fetchOpenAIModels(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<OpenAIModelInfo[]> {
  const url = normalizeBaseUrl(baseUrl);
  if (!apiKey.trim()) throw new AppError(400, 'OPENAI_KEY_MISSING', 'Введите API-ключ для этого адреса.');
  let response: Response;
  try {
    response = await fetchImpl(`${url}/models`, {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppError(502, 'OPENAI_UNAVAILABLE', 'Не удалось связаться с API. Проверьте базовый URL.');
  }
  if (!response.ok) throw mapHttpError(response.status, await readProviderError(response));
  const payload = (await response.json().catch(() => null)) as {
    data?: Array<{
      id?: string;
      name?: string;
      context_length?: number;
      created?: number;
      pricing?: { prompt?: string };
    }>;
  };
  if (!Array.isArray(payload?.data)) {
    throw new AppError(502, 'OPENAI_BAD_RESPONSE', 'API не вернул каталог моделей.');
  }
  return payload.data
    .filter((m): m is { id: string; name?: string; context_length?: number; created?: number; pricing?: { prompt?: string } } => typeof m?.id === 'string')
    .map((m) => ({
      id: m.id,
      name: typeof m.name === 'string' && m.name.trim() ? m.name : m.id,
      contextLength: typeof m.context_length === 'number' ? m.context_length : null,
      promptPrice: typeof m.pricing?.prompt === 'string' ? m.pricing.prompt : null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
