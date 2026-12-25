import { describe, expect, it } from 'vitest';
const BASE_URL = 'https://provider.example/proxy/v1';
import { AppError } from '../src/errors.js';
import {
  DEFAULT_SYSTEM_PROMPT,
  buildPostMessages,
  extractJsonObject,
  generatePost,
  parseGeneratedPost,
  fetchOpenAIModels,
  type GeneratePostInput,
} from '../src/services/openai.js';

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function makeFetch(handler: FetchHandler) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function chatOk(content: unknown): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

function expectSyncError(fn: () => unknown, code: string, status?: number): AppError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    if (status !== undefined) expect(appError.status).toBe(status);
    return appError;
  }
  throw new Error(`Ожидалась ошибка ${code}, но функция завершилась успешно`);
}

async function expectAsyncError(promise: Promise<unknown>, code: string, status?: number): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    if (status !== undefined) expect(appError.status).toBe(status);
    return appError;
  }
  throw new Error(`Ожидалась ошибка ${code}, но промис успешно завершился`);
}

const VALID_JSON = '{"post_text":"Готовый текст поста","image_prompt":"a serene landscape, 16:9"}';

function baseInput(overrides: Partial<GeneratePostInput> = {}): GeneratePostInput {
  return {
    baseUrl: `${BASE_URL}///`,
    apiKey: 'sk-or-test-key',
    model: 'openai/gpt-6-luna',
    communityName: 'Тестовый паблик',
    topic: 'Запуск нового сезона',
    length: 'medium',
    ...overrides,
  };
}

function parseBody(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* extractJsonObject                                                   */
/* ------------------------------------------------------------------ */

describe('extractJsonObject', () => {
  it('разбирает чистый JSON-объект', () => {
    expect(extractJsonObject('{"post_text":"текст","image_prompt":"prompt"}')).toEqual({
      post_text: 'текст',
      image_prompt: 'prompt',
    });
  });

  it('разбирает JSON в markdown-блоке ```json', () => {
    const content = '```json\n{\n  "post_text": "Привет",\n  "image_prompt": "cat"\n}\n```';
    expect(extractJsonObject(content)).toEqual({ post_text: 'Привет', image_prompt: 'cat' });
  });

  it('разбирает JSON в markdown-блоке без указания языка', () => {
    expect(extractJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('игнорирует BOM в начале ответа', () => {
    expect(extractJsonObject('\uFEFF{"a": "b"}')).toEqual({ a: 'b' });
    expect(extractJsonObject('\uFEFF```json\n{"a": "b"}\n```')).toEqual({ a: 'b' });
  });

  it('достаёт объект из текста до и после него', () => {
    const content = 'Вот результат:\n{"post_text": "Текст {со скобками}", "image_prompt": "p"}\nГотово!';
    expect(extractJsonObject(content)).toEqual({
      post_text: 'Текст {со скобками}',
      image_prompt: 'p',
    });
  });

  it('разбирает вложенные объекты', () => {
    expect(extractJsonObject('{"a":{"b":[1,2,{"c":3}]}}')).toEqual({ a: { b: [1, 2, { c: 3 }] } });
  });

  it('отклоняет массивы, пустой ответ и текст без JSON', () => {
    for (const content of ['', '   ', 'просто текст', '[1, 2, 3]', '{"a": 1', '```json\nне json\n```']) {
      const error = expectSyncError(() => extractJsonObject(content), 'OPENAI_BAD_RESPONSE', 502);
      expect(error.message).toContain('Не удалось разобрать JSON');
    }
  });
});

/* ------------------------------------------------------------------ */
/* parseGeneratedPost                                                  */
/* ------------------------------------------------------------------ */

describe('parseGeneratedPost', () => {
  it('читает поля post_text и image_prompt и обрезает пробелы', () => {
    expect(parseGeneratedPost('{"post_text":"  Привет, мир!  ","image_prompt":"  a cat in space  "}')).toEqual({
      postText: 'Привет, мир!',
      imagePrompt: 'a cat in space',
    });
  });

  it('поддерживает camelCase и альтернативные имена полей', () => {
    expect(parseGeneratedPost('{"postText":"Текст","imagePrompt":"Prompt"}')).toEqual({
      postText: 'Текст',
      imagePrompt: 'Prompt',
    });
    expect(parseGeneratedPost('{"text":"Текст","prompt":"Prompt"}')).toEqual({
      postText: 'Текст',
      imagePrompt: 'Prompt',
    });
    expect(parseGeneratedPost('{"post":"Текст","image":"Prompt"}')).toEqual({
      postText: 'Текст',
      imagePrompt: 'Prompt',
    });
  });

  it('пропускает пустые значения и берёт следующее подходящее поле', () => {
    expect(parseGeneratedPost('{"post_text":"   ","postText":"Запасной","image_prompt":"Prompt"}')).toEqual({
      postText: 'Запасной',
      imagePrompt: 'Prompt',
    });
  });

  it('возвращает ошибку при неполном ответе', () => {
    const error = expectSyncError(() => parseGeneratedPost('{"post_text":"Только текст"}'), 'OPENAI_BAD_RESPONSE', 502);
    expect(error.message).toContain('неполный ответ');

    expectSyncError(() => parseGeneratedPost('{"image_prompt":"Только промпт"}'), 'OPENAI_BAD_RESPONSE', 502);
    expectSyncError(() => parseGeneratedPost('{"post_text":"Текст","image_prompt":"   "}'), 'OPENAI_BAD_RESPONSE', 502);
    expectSyncError(() => parseGeneratedPost('{"post_text":123,"image_prompt":"Prompt"}'), 'OPENAI_BAD_RESPONSE', 502);
    expectSyncError(() => parseGeneratedPost('{}'), 'OPENAI_BAD_RESPONSE', 502);
  });

  it('отклоняет слишком длинный текст поста', () => {
    const ok = JSON.stringify({ post_text: 'а'.repeat(18_000), image_prompt: 'p' });
    expect(parseGeneratedPost(ok).postText).toHaveLength(18_000);

    const tooLong = JSON.stringify({ post_text: 'а'.repeat(18_001), image_prompt: 'p' });
    const error = expectSyncError(() => parseGeneratedPost(tooLong), 'OPENAI_BAD_RESPONSE', 502);
    expect(error.message).toContain('слишком длинный');
  });
});

/* ------------------------------------------------------------------ */
/* buildPostMessages                                                   */
/* ------------------------------------------------------------------ */

describe('buildPostMessages', () => {
  it('использует встроенный системный промпт, если пользовательский не задан', () => {
    const messages = buildPostMessages({
      communityName: 'Мой клуб',
      topic: '  Как начать бегать по утрам  ',
      length: 'short',
    });

    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: 'system', content: DEFAULT_SYSTEM_PROMPT });
    expect(messages[1].role).toBe('user');
    const user = messages[1].content;
    expect(user).toContain('Сообщество: «Мой клуб».');
    expect(user).toContain('Объём: Короткий (до 600 знаков)');
    expect(user).toContain('350–600');
    expect(user).toContain('Как начать бегать по утрам');
    expect(user).toContain('Следуй системному промпту и брифу.');
    expect(user).toContain('Верни только JSON-объект');
  });

  it('подставляет пользовательский системный промпт вместо встроенного', () => {
    const custom = 'Ты — ироничный автор телеграм-канала. Пиши коротко и с юмором.';
    const messages = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'medium',
      systemPrompt: `  ${custom}  `,
    });

    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: 'system', content: custom });
    expect(messages[1].content).toContain('Следуй системному промпту и брифу.');
  });

  it('игнорирует пустой (после обрезки) пользовательский промпт', () => {
    const [system] = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'medium',
      systemPrompt: '   ',
    });
    expect(system.content).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  it('при useSystemPrompt: false не добавляет system-сообщение', () => {
    const messages = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'long',
      systemPrompt: 'Кастомный промпт',
      useSystemPrompt: false,
    });

    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).not.toContain('Кастомный промпт');
    expect(messages[0].content).not.toContain('Следуй системному промпту');
    expect(messages[0].content).toContain('Системный промпт не используется');
    expect(messages[0].content).toContain('Объём: Длинный (1100–1600 знаков)');
    expect(messages[0].content).toContain('1100–1600');
  });

  it('для неизвестного объёма использует средний по умолчанию', () => {
    const [, user] = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'unknown-length',
    });
    expect(user.content).toContain('Объём: Средний (750–1000 знаков)');
    expect(user.content).toContain('750–1000');
  });

  it('добавляет не более трёх последних постов и нормализует их', () => {
    const longSnippet = 'очень длинный пост '.repeat(30);
    const messages = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'long',
      recentPosts: ['Первый\n\nпост', 'Второй   пост', longSnippet, 'Четвёртый пост'],
    });
    const user = messages[messages.length - 1].content;
    expect(user).toContain('Последние посты этого паблика');
    expect(user).toContain('— Первый пост');
    expect(user).toContain('— Второй пост');
    expect(user).toContain(`— ${longSnippet.replace(/\s+/g, ' ').trim().slice(0, 280)}`);
    expect(user).not.toContain('Четвёртый пост');
    // В сниппете не больше 280 символов исходного текста.
    const longLine = user.split('\n').find((line) => line.startsWith('— очень длинный'));
    expect(longLine).toBeDefined();
    expect(longLine!.length).toBe(2 + 280);
  });

  it('не добавляет блок последних постов для пустого массива', () => {
    const messages = buildPostMessages({
      communityName: 'Клуб',
      topic: 'Тема',
      length: 'long',
      recentPosts: [],
    });
    expect(messages[messages.length - 1].content).not.toContain('Последние посты');
  });
});

/* ------------------------------------------------------------------ */
/* generatePost                                                        */
/* ------------------------------------------------------------------ */

describe('generatePost', () => {
  it('требует модель и API-ключ до обращения к сети', async () => {
    const { fetchImpl, calls } = makeFetch(() => chatOk(VALID_JSON));

    await expectAsyncError(generatePost(baseInput({ model: '   ', fetchImpl })), 'MODEL_REQUIRED', 400);
    await expectAsyncError(generatePost(baseInput({ apiKey: '  ', fetchImpl })), 'OPENAI_KEY_MISSING', 400);
    expect(calls).toHaveLength(0);
  });

  it('успешно генерирует пост через structured outputs', async () => {
    const { fetchImpl, calls } = makeFetch(() => chatOk(VALID_JSON));
    const result = await generatePost(
      baseInput({
        apiKey: '  sk-or-test-key  ',
        model: '  openai/gpt-6-luna  ',
        fetchImpl,
      }),
    );

    expect(result).toEqual({
      postText: 'Готовый текст поста',
      imagePrompt: 'a serene landscape, 16:9',
      model: 'openai/gpt-6-luna',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE_URL}/chat/completions`);
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({
      Authorization: 'Bearer sk-or-test-key',
      'Content-Type': 'application/json',

    });
    const body = parseBody(calls[0].init);
    expect(body.model).toBe('openai/gpt-6-luna');
    expect(body.temperature).toBe(0.8);
    expect(body.messages).toHaveLength(2);
    expect(body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: {
        name: 'vk_post',
        strict: true,
        schema: { type: 'object', required: ['post_text', 'image_prompt'] },
      },
    });
  });

  it('добавляет system-сообщение с пользовательским промптом и убирает его при обходе', async () => {
    const withPrompt = makeFetch(() => chatOk(VALID_JSON));
    await generatePost(
      baseInput({ fetchImpl: withPrompt.fetchImpl, systemPrompt: 'Пиши как капитан корабля.' }),
    );
    const body = parseBody(withPrompt.calls[0].init);
    const messages = body.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: 'system', content: 'Пиши как капитан корабля.' });
    expect(messages[1].content).toContain('Следуй системному промпту и брифу.');

    const bypass = makeFetch(() => chatOk(VALID_JSON));
    await generatePost(
      baseInput({ fetchImpl: bypass.fetchImpl, systemPrompt: 'Пиши как капитан корабля.', useSystemPrompt: false }),
    );
    const bypassBody = parseBody(bypass.calls[0].init);
    const bypassMessages = bypassBody.messages as Array<{ role: string; content: string }>;
    expect(bypassMessages).toHaveLength(1);
    expect(bypassMessages[0].role).toBe('user');
    expect(bypassMessages[0].content).toContain('Системный промпт не используется');
    expect(JSON.stringify(bypassBody)).not.toContain('капитан');
  });

  it('поддерживает ответ content в виде массива частей', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      chatOk([
        { type: 'text', text: '{"post_text":"Часть 1, ' },
        { type: 'image_url', image_url: { url: 'https://example.com/x.png' } },
        { type: 'text', text: 'часть 2","image_prompt":"Prompt"}' },
      ]),
    );
    const result = await generatePost(baseInput({ fetchImpl }));
    expect(result.postText).toBe('Часть 1, часть 2');
    expect(result.imagePrompt).toBe('Prompt');
    expect(calls).toHaveLength(1);
  });

  it('ограничивает temperature диапазоном 0–2', async () => {
    const high = makeFetch(() => chatOk(VALID_JSON));
    await generatePost(baseInput({ temperature: 5, fetchImpl: high.fetchImpl }));
    expect(parseBody(high.calls[0].init).temperature).toBe(2);

    const low = makeFetch(() => chatOk(VALID_JSON));
    await generatePost(baseInput({ temperature: -3, fetchImpl: low.fetchImpl }));
    expect(parseBody(low.calls[0].init).temperature).toBe(0);

    const custom = makeFetch(() => chatOk(VALID_JSON));
    await generatePost(baseInput({ temperature: 0.3, fetchImpl: custom.fetchImpl }));
    expect(parseBody(custom.calls[0].init).temperature).toBe(0.3);
  });

  it('разбирает ответ в markdown-блоке и с текстом вокруг', async () => {
    const fenced = makeFetch(() => chatOk('```json\n' + VALID_JSON + '\n```'));
    expect((await generatePost(baseInput({ fetchImpl: fenced.fetchImpl }))).postText).toBe('Готовый текст поста');

    const prose = makeFetch(() => chatOk('Конечно! Вот пост:\n' + VALID_JSON + '\nНадеюсь, подойдёт.'));
    const result = await generatePost(baseInput({ fetchImpl: prose.fetchImpl }));
    expect(result.imagePrompt).toBe('a serene landscape, 16:9');
  });

  it('переходит на json_object после HTTP 400 и успешно завершается', async () => {
    const { fetchImpl, calls } = makeFetch(() => {
      // makeFetch добавляет вызов в calls до вызова обработчика, поэтому первая попытка — это calls.length === 1.
      if (calls.length === 1) {
        return jsonResponse({ error: { message: 'response_format json_schema is not supported' } }, 400);
      }
      return chatOk(VALID_JSON);
    });

    const result = await generatePost(baseInput({ fetchImpl }));
    expect(result.postText).toBe('Готовый текст поста');
    expect(calls).toHaveLength(2);

    const first = parseBody(calls[0].init);
    expect(first.response_format).toMatchObject({ type: 'json_schema' });
    expect(first.messages).toHaveLength(2);

    const second = parseBody(calls[1].init);
    expect(second.response_format).toEqual({ type: 'json_object' });
    const secondMessages = second.messages as Array<{ role: string; content: string }>;
    expect(secondMessages).toHaveLength(3);
    expect(secondMessages[2].role).toBe('user');
    expect(secondMessages[2].content).toContain('JSON');
  });

  it('доходит до третьей попытки без response_format после 400 и 422', async () => {
    const { fetchImpl, calls } = makeFetch(() => {
      if (calls.length === 1) return jsonResponse({ error: { message: 'bad schema' } }, 400);
      if (calls.length === 2) return jsonResponse({ error: { message: 'unprocessable' } }, 422);
      return chatOk(VALID_JSON);
    });

    const result = await generatePost(baseInput({ fetchImpl }));
    expect(result.postText).toBe('Готовый текст поста');
    expect(calls).toHaveLength(3);

    const third = parseBody(calls[2].init);
    expect('response_format' in third).toBe(false);
    expect((third.messages as unknown[]).length).toBe(3);
    expect(third.model).toBe('openai/gpt-6-luna');
    expect(third.temperature).toBe(0.8);
  });

  it('возвращает последнюю ошибку, если все три попытки отклонены', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ error: { message: 'последняя причина' } }, 400));
    const error = await expectAsyncError(generatePost(baseInput({ fetchImpl })), 'OPENAI_BAD_REQUEST', 400);
    expect(calls).toHaveLength(3);
    expect(error.message).toContain('последняя причина');
    expect((error as AppError & { httpStatus?: number }).httpStatus).toBe(400);
  });

  it('повторяет запрос при 404 (модель/эндпоинт не найдены) и отдаёт ошибку после третьей попытки', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ error: { message: 'model not found' } }, 404));
    const error = await expectAsyncError(generatePost(baseInput({ fetchImpl })), 'OPENAI_MODEL_NOT_FOUND', 404);
    expect(calls).toHaveLength(3);
    expect(error.message).toContain('model not found');
  });

  it.each([
    [401, 'OPENAI_AUTH', 401, 'отклонил API-ключ'],
    [402, 'OPENAI_INSUFFICIENT_FUNDS', 402, 'недостаточно средств'],
    [403, 'OPENAI_FORBIDDEN', 403, 'запретил запрос'],
    [429, 'OPENAI_RATE_LIMIT', 429, 'ограничил частоту'],
    [500, 'OPENAI_UNAVAILABLE', 502, 'временно недоступен'],
    [503, 'OPENAI_UNAVAILABLE', 502, 'временно недоступен'],
  ])('не повторяет запрос при HTTP %i → %s', async (status, code, expectedStatus, messagePart) => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ error: { message: 'провайдер: сбой' } }, status));
    const error = await expectAsyncError(generatePost(baseInput({ fetchImpl })), code, expectedStatus);
    expect(calls).toHaveLength(1);
    expect(error.message).toContain(messagePart);
    expect((error as AppError & { httpStatus?: number }).httpStatus).toBe(status);
  });

  it('разбирает строковую ошибку провайдера и не-JSON тело ошибки', async () => {
    const stringError = makeFetch(() => jsonResponse({ error: 'строковая ошибка' }, 403));
    const first = await expectAsyncError(generatePost(baseInput({ fetchImpl: stringError.fetchImpl })), 'OPENAI_FORBIDDEN', 403);
    expect(first.message).toContain('строковая ошибка');

    const plain = makeFetch(() => new Response('<html>Bad Request</html>', { status: 400 }));
    const second = await expectAsyncError(generatePost(baseInput({ fetchImpl: plain.fetchImpl })), 'OPENAI_BAD_REQUEST', 400);
    expect(second.message).toContain('код 400');
  });

  it('обрабатывает сетевую ошибку и таймаут', async () => {
    const network = makeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const netError = await expectAsyncError(generatePost(baseInput({ fetchImpl: network.fetchImpl })), 'OPENAI_UNAVAILABLE', 502);
    expect(netError.message).toContain('Не удалось связаться');

    const timeout = makeFetch(() => {
      throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    });
    const timeoutError = await expectAsyncError(generatePost(baseInput({ fetchImpl: timeout.fetchImpl })), 'OPENAI_TIMEOUT', 504);
    expect(timeoutError.message).toContain('не ответил вовремя');
  });

  it('не повторяет запрос при пустом, некорректном или неполном ответе модели', async () => {
    for (const content of ['', '   ', 'не JSON вовсе', '{"post_text":"без промпта"}']) {
      const { fetchImpl, calls } = makeFetch(() => chatOk(content));
      await expectAsyncError(generatePost(baseInput({ fetchImpl })), 'OPENAI_BAD_RESPONSE', 502);
      expect(calls).toHaveLength(1);
    }
  });

  it('обрабатывает ошибку внутри payload с кодом 200 и некорректный JSON', async () => {
    const payloadError = makeFetch(() => jsonResponse({ error: { message: 'внутренняя ошибка' } }));
    const first = await expectAsyncError(generatePost(baseInput({ fetchImpl: payloadError.fetchImpl })), 'OPENAI_BAD_RESPONSE', 502);
    expect(first.message).toContain('внутренняя ошибка');
    expect(payloadError.calls).toHaveLength(1);

    const badJson = makeFetch(() => new Response('<html>ok</html>', { status: 200 }));
    const second = await expectAsyncError(generatePost(baseInput({ fetchImpl: badJson.fetchImpl })), 'OPENAI_BAD_RESPONSE', 502);
    expect(second.message).toContain('некорректный ответ');

    const noChoices = makeFetch(() => jsonResponse({ choices: [] }));
    await expectAsyncError(generatePost(baseInput({ fetchImpl: noChoices.fetchImpl })), 'OPENAI_BAD_RESPONSE', 502);
  });

  it('не повторяет запрос при ошибке разбора ответа, даже если в сообщении упомянут JSON', async () => {
    const { fetchImpl, calls } = makeFetch(() => chatOk('{"post_text": "без закрывающей скобки"'));
    const error = await expectAsyncError(generatePost(baseInput({ fetchImpl })), 'OPENAI_BAD_RESPONSE', 502);
    expect(error.message).toContain('Не удалось разобрать JSON');
    expect(calls).toHaveLength(1);
  });
});

describe('fetchOpenAIModels', () => {
  it('проверяет URL и ключ до отправки запроса', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ data: [] }));
    await expectAsyncError(fetchOpenAIModels(BASE_URL, ' ', fetchImpl), 'OPENAI_KEY_MISSING', 400);
    for (const baseUrl of ['', 'ftp://host', 'https://user:pass@host', 'https://host/?key=x', 'https://host/#x']) {
      await expectAsyncError(generatePost(baseInput({ baseUrl, fetchImpl })), 'INVALID_OPENAI_URL', 400);
    }
    expect(calls).toHaveLength(0);
  });

  it('загружает каталог с авторизацией для каждого адреса', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ data: [{ id: 'local' }] }));
    const models = await fetchOpenAIModels('http://localhost:1234/v1/', ' key ', fetchImpl);
    expect(models[0]).toMatchObject({ id: 'local', name: 'local' });
    await fetchOpenAIModels(BASE_URL, 'other', fetchImpl);
    expect(calls.map(c => c.url)).toEqual(['http://localhost:1234/v1/models', `${BASE_URL}/models`]);
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer key' });
    expect(calls[1].init?.headers).toEqual({ Authorization: 'Bearer other' });
  });

  it('не принимает произвольный ответ за каталог', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({}));
    await expectAsyncError(fetchOpenAIModels(BASE_URL, 'key', fetchImpl), 'OPENAI_BAD_RESPONSE', 502);
  });
  it('сообщает об отклонённом ключе и недостатке средств', async () => {
    const unauthorized = makeFetch(() => jsonResponse({ error: { message: 'User not found.' } }, 401));
    const authError = await expectAsyncError(fetchOpenAIModels(BASE_URL, 'sk-bad', unauthorized.fetchImpl), 'OPENAI_AUTH', 401);
    expect(authError.message).toContain('отклонил API-ключ');
    expect(unauthorized.calls).toHaveLength(1);

    const payment = makeFetch(() => jsonResponse({ error: { message: 'Insufficient credits' } }, 402));
    await expectAsyncError(fetchOpenAIModels(BASE_URL, 'sk-empty', payment.fetchImpl), 'OPENAI_INSUFFICIENT_FUNDS', 402);
  });

  it('обрабатывает сетевую ошибку и HTTP 500', async () => {
    const network = makeFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    const netError = await expectAsyncError(fetchOpenAIModels(BASE_URL, 'sk-test', network.fetchImpl), 'OPENAI_UNAVAILABLE', 502);
    expect(netError.message).toContain('Не удалось связаться с API');

    const server = makeFetch(() => new Response('upstream error', { status: 500 }));
    const serverError = await expectAsyncError(fetchOpenAIModels(BASE_URL, 'sk-test', server.fetchImpl), 'OPENAI_UNAVAILABLE', 502);
    expect(serverError.message).toContain('код 500');
  });
});
