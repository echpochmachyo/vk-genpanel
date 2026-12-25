import { afterAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import {
  mapComfyEvent,
  normalizeComfyMessage,
  runComfyWorkflow,
  testComfyServer,
} from '../src/services/comfy.js';

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function makeFetch(handler: FetchHandler) {
  const calls: Array<{ url: string; init?: RequestInit; method: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    calls.push({ url, init, method });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function expectError(promise: Promise<unknown>, code: string, status: number): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    expect(appError.status).toBe(status);
    return appError;
  }
  throw new Error(`Ожидалась ошибка ${code}, но промис успешно завершился`);
}

/* ------------------------------------------------------------------ */
/* Фейковый WebSocket                                                  */
/* ------------------------------------------------------------------ */

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static reset() {
    FakeWebSocket.instances = [];
  }

  url: string;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

afterAll(() => {
  FakeWebSocket.reset();
});

const WORKFLOW = { '3': { class_type: 'KSampler', inputs: {} } };

interface HistoryEntry {
  status: {
    completed?: boolean;
    status_str?: string;
    messages?: unknown[];
  };
  outputs?: Record<string, { images: Array<Record<string, string>> }>;
}

function historyResponse(entry: HistoryEntry, promptId = 'prompt-1'): Response {
  return jsonResponse({ [promptId]: entry });
}

const RUNNING: HistoryEntry = { status: { completed: false, status_str: 'running' } };
const SUCCEEDED: HistoryEntry = {
  status: { completed: true, status_str: 'success' },
  outputs: {
    '9': {
      images: [
        { filename: 'ComfyUI_00001_.png', subfolder: '', type: 'output' },
        { filename: 'ComfyUI_00001_.png', subfolder: '', type: 'output' }, // дубликат
      ],
    },
  },
};

function happyFetch(options: { historyEntries?: HistoryEntry[] } = {}) {
  const entries = options.historyEntries ?? [RUNNING, SUCCEEDED];
  return makeFetch((url) => {
    if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1', number: 1 });
    if (url.includes('/history/')) {
      const entry = entries.shift();
      return historyResponse(entry ?? entries[entries.length - 1]!);
    }
    return new Response('not found', { status: 404 });
  });
}

const BASE_OPTIONS = {
  comfyUrl: 'http://127.0.0.1:8188',
  timeoutSec: 5,
  workflow: WORKFLOW,
  pollIntervalMs: 5,
};

/* ------------------------------------------------------------------ */
/* runComfyWorkflow: успешный прогон                                   */
/* ------------------------------------------------------------------ */

describe('runComfyWorkflow: успешный прогон', () => {
  it('отправляет workflow в /prompt, ждёт историю и возвращает candidates', async () => {
    FakeWebSocket.reset();
    const { fetchImpl, calls } = happyFetch();
    const progress: Array<{ progress?: number; message?: string }> = [];

    const promise = runComfyWorkflow({
      ...BASE_OPTIONS,
      pollIntervalMs: 100,
      fetchImpl,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
      onProgress: (update) => progress.push(update),
    });

    // Ждём, пока задача уйдёт в ComfyUI и появится promptId, затем шлём события сокета.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const socket = FakeWebSocket.instances[0]!;
    socket.emit({ type: 'executed', data: { node: '9', output: { images: [{ filename: 'x.png' }] } } });

    const outcome = await promise;

    expect(outcome.promptId).toBe('prompt-1');
    expect(outcome.outputs).toHaveLength(1);
    expect(outcome.outputs[0]).toMatchObject({
      filename: 'ComfyUI_00001_.png',
      subfolder: '',
      type: 'output',
      url: 'http://127.0.0.1:8188/view?filename=ComfyUI_00001_.png&subfolder=&type=output',
    });

    const submit = calls.find((call) => call.url.endsWith('/prompt'));
    expect(submit?.method).toBe('POST');
    const body = JSON.parse(String(submit?.init?.body));
    expect(body).toEqual({ prompt: WORKFLOW, client_id: expect.any(String) });

    const history = calls.filter((call) => call.url.includes('/history/prompt-1'));
    expect(history.length).toBeGreaterThanOrEqual(2);

    // Прогресс: очередь → готовность.
    expect(progress.map((update) => update.message)).toContain('Запрос отправлен в ComfyUI');
    expect(progress.some((update) => (update.progress ?? 0) >= 90)).toBe(true);
  });

  it('использует переданный clientId и ws-адрес с /ws?clientId=…', async () => {
    FakeWebSocket.reset();
    const { fetchImpl, calls } = happyFetch();

    await runComfyWorkflow({
      ...BASE_OPTIONS,
      pollIntervalMs: 100,
      clientId: 'my-client',
      fetchImpl,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toBe('ws://127.0.0.1:8188/ws?clientId=my-client');

    const submit = calls.find((call) => call.url.endsWith('/prompt'))!;
    const body = JSON.parse(String(submit.init?.body));
    expect(body.client_id).toBe('my-client');
  });

  it('работает без WebSocket (прогресс только по истории)', async () => {
    FakeWebSocket.reset();
    const { fetchImpl } = happyFetch();

    const outcome = await runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl });
    expect(outcome.outputs).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('нормализует адрес с хвостовым слэшем и путём', async () => {
    FakeWebSocket.reset();
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      return historyResponse({ status: { completed: true, status_str: 'success' }, outputs: {} });
    });

    await runComfyWorkflow({
      ...BASE_OPTIONS,
      comfyUrl: 'http://localhost:8188/',
      fetchImpl,
    });

    expect(calls.find((call) => call.url.endsWith('/prompt'))).toBeDefined();
    expect(calls.some((call) => call.url.includes('//prompt'))).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* runComfyWorkflow: ошибки                                            */
/* ------------------------------------------------------------------ */

describe('runComfyWorkflow: ошибки', () => {
  it('отклоняет некорректный адрес', async () => {
    await expectError(
      runComfyWorkflow({ ...BASE_OPTIONS, comfyUrl: 'не url', fetchImpl: makeFetch(() => new Response('')).fetchImpl }),
      'INVALID_COMFY_URL',
      400,
    );
    await expectError(
      runComfyWorkflow({
        ...BASE_OPTIONS,
        comfyUrl: 'ftp://127.0.0.1:8188',
        fetchImpl: makeFetch(() => new Response('')).fetchImpl,
      }),
      'INVALID_COMFY_URL',
      400,
    );
  });

  it('ошибка сети при отправке → COMFY_UNAVAILABLE (503)', async () => {
    const { fetchImpl } = makeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const error = await expectError(
      runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }),
      'COMFY_UNAVAILABLE',
      503,
    );
    expect(error.message).toContain('Не удалось подключиться к ComfyUI');
  });

  it('HTTP 400 с node_errors → COMFY_INVALID_WORKFLOW (400) с деталями', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(
        {
          error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' },
          node_errors: {
            '6': {
              class_type: 'CLIPTextEncode',
              errors: [{ message: 'Value not in list', details: 'clip: "unknown_model"' }],
            },
          },
        },
        400,
      ),
    );

    const error = await expectError(
      runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }),
      'COMFY_INVALID_WORKFLOW',
      400,
    );
    expect(error.message).toContain('Value not in list');
    expect(error.message).toContain('узел 6');
    expect((error.details as { nodeErrors?: unknown }).nodeErrors).toBeDefined();
  });

  it('HTTP 400 без node_errors → COMFY_FAILED (400)', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({ error: { message: 'bad request' } }, 400));
    const error = await expectError(runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }), 'COMFY_FAILED', 400);
    expect(error.message).toContain('bad request');
  });

  it('прочие HTTP-ошибки → COMFY_FAILED (502)', async () => {
    const { fetchImpl } = makeFetch(() => new Response('boom', { status: 500 }));
    const error = await expectError(runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }), 'COMFY_FAILED', 502);
    expect(error.message).toContain('500');
  });

  it('ответ без prompt_id → COMFY_FAILED (502)', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({ number: 1 }));
    await expectError(runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }), 'COMFY_FAILED', 502);
  });

  it('execution_error в истории → COMFY_FAILED (502) с узлом', async () => {
    const { fetchImpl } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      return historyResponse({
        status: {
          completed: false,
          status_str: 'error',
          messages: [
            ['execution_error', { node_id: '7', node_type: 'KSampler', exception_message: 'CUDA out of memory' }],
          ],
        },
      });
    });

    const error = await expectError(runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }), 'COMFY_FAILED', 502);
    expect(error.message).toContain('узел 7');
    expect(error.message).toContain('KSampler');
    expect(error.message).toContain('CUDA out of memory');
  });

  it('потеря связи при опросе истории → COMFY_UNAVAILABLE (503)', async () => {
    const { fetchImpl } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      throw new TypeError('socket hang up');
    });

    await expectError(runComfyWorkflow({ ...BASE_OPTIONS, fetchImpl }), 'COMFY_UNAVAILABLE', 503);
  });

  it('таймаут → COMFY_TIMEOUT (504) и прерывание задачи в ComfyUI', async () => {
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      if (url.endsWith('/interrupt')) return jsonResponse({});
      if (url.endsWith('/queue')) return jsonResponse({});
      return historyResponse({ status: { completed: false, status_str: 'running' } });
    });

    const error = await expectError(
      runComfyWorkflow({ ...BASE_OPTIONS, timeoutSec: 1, fetchImpl }),
      'COMFY_TIMEOUT',
      504,
    );
    expect(error.message).toContain('1 с');
    expect(calls.some((call) => call.url.endsWith('/interrupt'))).toBe(true);
    const queue = calls.find((call) => call.url.endsWith('/queue'));
    expect(JSON.parse(String(queue?.init?.body))).toEqual({ delete: ['prompt-1'] });
  });

  it('отмена через onProcess → COMFY_CANCELLED (409) и прерывание', async () => {
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      if (url.endsWith('/interrupt')) return jsonResponse({});
      if (url.endsWith('/queue')) return jsonResponse({});
      return historyResponse({ status: { completed: false, status_str: 'running' } });
    });

    let cancel: (() => void) | null = null;
    const promise = runComfyWorkflow({
      ...BASE_OPTIONS,
      fetchImpl,
      onProcess: (cancelFn) => {
        cancel = cancelFn;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    cancel!();
    await expectError(promise, 'COMFY_CANCELLED', 409);
    expect(calls.some((call) => call.url.endsWith('/interrupt'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* События WebSocket                                                   */
/* ------------------------------------------------------------------ */

describe('normalizeComfyMessage', () => {
  it('преобразует сообщения ComfyUI в плоские события', () => {
    expect(normalizeComfyMessage(JSON.stringify({ type: 'status', data: { status: { exec_info: { queue_remaining: 2 } } } }))).toEqual({
      type: 'status',
      status: 'queue',
      queueRemaining: 2,
      message: 'В очереди ComfyUI: 2',
    });

    expect(normalizeComfyMessage(JSON.stringify({ type: 'execution_start', data: { prompt_id: 'p1' } }))).toEqual({
      type: 'execution_start',
      prompt_id: 'p1',
    });

    expect(normalizeComfyMessage(JSON.stringify({ type: 'progress', data: { value: 3, max: 20 } }))).toEqual({
      type: 'progress',
      completed: 3,
      total: 20,
    });

    expect(
      normalizeComfyMessage(
        JSON.stringify({
          type: 'executed',
          data: { node: '9', output: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } },
        }),
      ),
    ).toEqual({
      type: 'executed',
      node: '9',
      outputs: [{ category: 'images', filename: 'a.png', subfolder: '', type: 'output' }],
    });

    expect(
      normalizeComfyMessage(
        JSON.stringify({
          type: 'execution_error',
          data: { prompt_id: 'p1', node_id: '5', node_type: 'KSampler', exception_message: 'OOM' },
        }),
      ),
    ).toMatchObject({ type: 'execution_error', node_id: '5', node_type: 'KSampler', exception_message: 'OOM' });

    expect(normalizeComfyMessage(JSON.stringify({ type: 'execution_interrupted' }))).toEqual({
      type: 'execution_interrupted',
    });
  });

  it('возвращает null для не-JSON, не-объектов и сообщений без type', () => {
    expect(normalizeComfyMessage('просто текст')).toBeNull();
    expect(normalizeComfyMessage('[1,2,3]')).toBeNull();
    expect(normalizeComfyMessage('{"data":{}}')).toBeNull();
    expect(normalizeComfyMessage('{broken')).toBeNull();
    expect(normalizeComfyMessage(42)).toBeNull();
  });
});

describe('mapComfyEvent', () => {
  it('считает прогресс по шагам сэмплирования', () => {
    expect(mapComfyEvent({ type: 'progress', completed: 0, total: 20 })).toEqual({
      progress: 12,
      stage: 'Сэмплирование',
      message: 'Шаг 0 из 20',
    });
    expect(mapComfyEvent({ type: 'progress', completed: 20, total: 20 })?.progress).toBe(94);
  });

  it('игнорирует некорректный прогресс и события без изображения', () => {
    expect(mapComfyEvent({ type: 'progress', completed: 'abc', total: 20 })).toBeNull();
    expect(mapComfyEvent({ type: 'progress', completed: 5, total: 0 })).toBeNull();
    expect(mapComfyEvent({ type: 'executed', outputs: [] })).toBeNull();
    expect(mapComfyEvent({ type: 'unknown' })).toBeNull();
  });

  it('описывает очередь, старт и готовность', () => {
    expect(mapComfyEvent({ type: 'status', status: 'queue', message: 'В очереди ComfyUI: 1' })).toMatchObject({
      progress: 10,
      message: 'В очереди ComfyUI: 1',
    });
    expect(mapComfyEvent({ type: 'execution_start' })).toMatchObject({ progress: 12 });
    expect(
      mapComfyEvent({ type: 'executed', outputs: [{ category: 'images', filename: 'a.png' }] }),
    ).toMatchObject({ progress: 95 });
    expect(mapComfyEvent({ type: 'executing', node: '6', class_type: 'CLIPTextEncode' })).toMatchObject({
      message: 'Узел 6 · CLIPTextEncode',
    });
  });
});

/* ------------------------------------------------------------------ */
/* testComfyServer                                                     */
/* ------------------------------------------------------------------ */

describe('testComfyServer', () => {
  it('возвращает версию и устройство при успехе', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse({ system: { comfyui_version: '0.3.40' }, devices: [{ name: 'NVIDIA GeForce RTX' }] }),
    );

    const result = await testComfyServer('http://127.0.0.1:8188/', fetchImpl);
    expect(result).toEqual({
      ok: true,
      version: '0.3.40',
      message: 'ComfyUI 0.3.40 запущен · NVIDIA GeForce RTX',
    });
    expect(calls[0]!.url).toBe('http://127.0.0.1:8188/system_stats');
  });

  it('работает без версии и устройства', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({}));
    const result = await testComfyServer('http://127.0.0.1:8188', fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.version).toBeUndefined();
    expect(result.message).toContain('отвечает');
  });

  it('сообщает об HTTP-ошибке', async () => {
    const { fetchImpl } = makeFetch(() => new Response('nope', { status: 503 }));
    const result = await testComfyServer('http://127.0.0.1:8188', fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('503');
  });

  it('сообщает о недоступности сервера', async () => {
    const { fetchImpl } = makeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const result = await testComfyServer('http://127.0.0.1:8188', fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('не отвечает');
  });
});

/* ------------------------------------------------------------------ */
/* Прогресс через WebSocket                                            */
/* ------------------------------------------------------------------ */

describe('прогресс через WebSocket', () => {
  it('события сокета превращаются в onProgress, а завершение определяет история', async () => {
    FakeWebSocket.reset();
    let historyCalls = 0;
    const { fetchImpl } = makeFetch((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'prompt-1' });
      historyCalls += 1;
      if (historyCalls <= 1) return historyResponse({ status: { completed: false, status_str: 'running' } });
      return historyResponse({
        status: { completed: true, status_str: 'success' },
        outputs: { '9': { images: [{ filename: 'done.png', subfolder: '', type: 'output' }] } },
      });
    });

    const progress: Array<{ progress?: number; message?: string }> = [];
    const promise = runComfyWorkflow({
      ...BASE_OPTIONS,
      pollIntervalMs: 200,
      fetchImpl,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
      onProgress: (update) => progress.push(update),
    });

    // Ждём, пока submit завершится и появится promptId.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const socket = FakeWebSocket.instances[0]!;

    socket.emit({ type: 'status', data: {} });
    socket.emit({ type: 'execution_start', data: { prompt_id: 'prompt-1' } });
    socket.emit({ type: 'progress', data: { value: 5, max: 10 } });
    // Чужой prompt_id — событие не должно проходить.
    socket.emit({ type: 'progress', data: { value: 9, max: 10, prompt_id: 'other-task' } });

    const outcome = await promise;

    expect(outcome.outputs[0]!.filename).toBe('done.png');
    const messages = progress.map((update) => update.message ?? '');
    expect(messages).toContain('ComfyUI принял задачу');
    expect(messages).toContain('ComfyUI начал выполнение workflow');
    expect(messages).toContain('Шаг 5 из 10');
    expect(messages).not.toContain('Шаг 9 из 10');
    expect(socket.closed).toBe(true);
  });
});
