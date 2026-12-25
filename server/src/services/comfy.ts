import crypto from 'node:crypto';
import { AppError, errorMessage } from '../errors.js';

export interface ComfyOutputCandidate {
  filename: string;
  subfolder: string;
  type: string;
  /** Полный адрес для скачивания через /view. */
  url: string;
}

export interface ComfyEvent {
  type: string;
  status?: string;
  [key: string]: unknown;
}

export interface ComfyProgressUpdate {
  progress?: number;
  stage?: string;
  message?: string;
}

export interface ComfyRunOptions {
  comfyUrl: string;
  timeoutSec: number;
  /** Граф workflow в API-формате ComfyUI (уже с подставленным промптом). */
  workflow: Record<string, unknown>;
  clientId?: string;
  onProgress?: (update: ComfyProgressUpdate) => void;
  /** Передаёт функцию отмены, пока задача выполняется. */
  onProcess?: (cancel: () => void) => void;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  pollIntervalMs?: number;
}

export interface ComfyRunOutcome {
  outputs: ComfyOutputCandidate[];
  promptId: string | null;
}

export interface ComfyCheckResult {
  ok: boolean;
  version?: string;
  message: string;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;
const SUBMIT_TIMEOUT_MS = 30_000;
const POLL_FETCH_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBaseUrl(comfyUrl: string): string {
  const trimmed = String(comfyUrl || '').trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppError(400, 'INVALID_COMFY_URL', 'Некорректный адрес ComfyUI в настройках.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError(400, 'INVALID_COMFY_URL', 'Адрес ComfyUI должен начинаться с http:// или https://.');
  }
  return trimmed;
}

function socketUrl(base: string, clientId: string): string {
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const prefix = url.pathname.replace(/\/+$/, '');
  url.pathname = `${prefix}/ws`;
  url.search = `clientId=${encodeURIComponent(clientId)}`;
  return url.toString();
}

/* ------------------------------------------------------------------ */
/* События WebSocket → нормализованные плоские события                 */
/* ------------------------------------------------------------------ */

/**
 * Преобразует сообщение WebSocket ComfyUI (`{ type, data }`) в плоское событие
 * с полями, которые понимает mapComfyEvent. Возвращает null для нераспознанных.
 */
export function normalizeComfyMessage(raw: unknown): ComfyEvent | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return null;
  const type = parsed.type;
  const data = isRecord(parsed.data) ? parsed.data : {};
  const promptId = typeof data.prompt_id === 'string' ? data.prompt_id : undefined;

  switch (type) {
    case 'status': {
      const status = isRecord(data.status) ? data.status : {};
      const execInfo = isRecord(status.exec_info) ? status.exec_info : {};
      const queueRemaining = execInfo.queue_remaining;
      const event: ComfyEvent = { type: 'status', status: 'queue' };
      if (typeof queueRemaining === 'number' && Number.isFinite(queueRemaining)) {
        event.queueRemaining = queueRemaining;
        event.message =
          queueRemaining > 0 ? `В очереди ComfyUI: ${queueRemaining}` : 'Очередь ComfyUI свободна';
      }
      return event;
    }
    case 'execution_start':
      return { type: 'execution_start', ...(promptId ? { prompt_id: promptId } : {}) };
    case 'execution_cached': {
      const nodes = Array.isArray(data.nodes) ? data.nodes : [];
      return { type: 'execution_cached', nodes, ...(promptId ? { prompt_id: promptId } : {}) };
    }
    case 'executing':
      return {
        type: 'executing',
        node: data.node ?? null,
        ...(promptId ? { prompt_id: promptId } : {}),
      };
    case 'progress':
      return {
        type: 'progress',
        completed: data.value,
        total: data.max,
        ...(typeof data.node === 'string' || typeof data.node === 'number' ? { node: data.node } : {}),
        ...(promptId ? { prompt_id: promptId } : {}),
      };
    case 'executed': {
      const output = isRecord(data.output) ? data.output : {};
      const rawImages = Array.isArray(output.images) ? output.images : [];
      const outputs = rawImages
        .filter(isRecord)
        .map((image) => ({
          category: 'images',
          filename: image.filename,
          subfolder: image.subfolder,
          type: image.type,
        }));
      return {
        type: 'executed',
        node: data.node,
        outputs,
        ...(promptId ? { prompt_id: promptId } : {}),
      };
    }
    case 'execution_error':
      return {
        type: 'execution_error',
        node_id: data.node_id,
        node_type: data.node_type,
        exception_message: data.exception_message,
        exception_type: data.exception_type,
        ...(promptId ? { prompt_id: promptId } : {}),
      };
    case 'execution_interrupted':
      return { type: 'execution_interrupted', ...(promptId ? { prompt_id: promptId } : {}) };
    case 'execution_success':
      return { type: 'execution_success', ...(promptId ? { prompt_id: promptId } : {}) };
    default:
      return { type };
  }
}

export function mapComfyEvent(event: ComfyEvent): ComfyProgressUpdate | null {
  switch (event.type) {
    case 'queued':
      return { progress: 8, stage: 'В очереди ComfyUI', message: 'Запрос отправлен в ComfyUI' };
    case 'status': {
      if (event.status !== 'queue') return null;
      const message =
        typeof event.message === 'string' && event.message.trim()
          ? event.message.trim()
          : 'ComfyUI принял задачу';
      return { progress: 10, stage: 'В очереди ComfyUI', message };
    }
    case 'execution_start':
      return { progress: 12, stage: 'Генерация изображения', message: 'ComfyUI начал выполнение workflow' };
    case 'execution_cached':
      return { stage: 'Генерация изображения', message: 'Часть узлов взята из кэша ComfyUI' };
    case 'executing': {
      const node = event.node ?? event.node_id;
      if (node === null || node === undefined || node === '') return null;
      const title = typeof event.title === 'string' && event.title.trim() ? event.title.trim() : '';
      const classType = typeof event.class_type === 'string' ? event.class_type : '';
      const label = title || classType;
      return {
        stage: 'Генерация изображения',
        message: label ? `Узел ${String(node)} · ${label}` : `Выполняется узел ${String(node)}`,
      };
    }
    case 'progress': {
      // null, пустая строка и булевы значения не должны превращаться в 0 через Number().
      const toNumber = (value: unknown): number => {
        if (typeof value === 'number') return value;
        if (typeof value === 'string' && value.trim() !== '') return Number(value);
        return Number.NaN;
      };
      const completed = toNumber(event.completed);
      const total = toNumber(event.total);
      if (!Number.isFinite(completed) || !Number.isFinite(total) || total <= 0) return null;
      const clamped = Math.min(completed, total);
      const progress = 12 + Math.round((clamped / total) * 82);
      return { progress: Math.min(94, progress), stage: 'Сэмплирование', message: `Шаг ${clamped} из ${total}` };
    }
    case 'executed': {
      const outputs = Array.isArray(event.outputs) ? event.outputs : [];
      const hasImage = outputs.some((raw) => {
        if (!isRecord(raw)) return false;
        const filename = raw.filename;
        const type = raw.type ?? raw.category;
        return (
          type === 'images' ||
          (typeof filename === 'string' && IMAGE_EXT_RE.test(filename))
        );
      });
      if (!hasImage) return null;
      return { progress: 95, stage: 'Сохранение результата', message: 'Изображение готово, сохраняем…' };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Ошибки ComfyUI                                                      */
/* ------------------------------------------------------------------ */

interface ComfyErrorInfo {
  message: string;
  nodeErrors?: unknown;
  raw?: unknown;
}

function describeNodeErrors(nodeErrors: unknown): { text: string; count: number } {
  if (!isRecord(nodeErrors)) return { text: '', count: 0 };
  const lines: string[] = [];
  let count = 0;
  for (const [nodeId, raw] of Object.entries(nodeErrors)) {
    if (!isRecord(raw)) continue;
    const classType = typeof raw.class_type === 'string' ? raw.class_type : '';
    const errors = Array.isArray(raw.errors) ? raw.errors : [];
    for (const rawError of errors) {
      if (!isRecord(rawError)) continue;
      const message = typeof rawError.message === 'string' ? rawError.message : 'ошибка проверки узла';
      const details = typeof rawError.details === 'string' && rawError.details.trim() ? ` (${rawError.details.trim()})` : '';
      lines.push(`узел ${nodeId}${classType ? ` · ${classType}` : ''}: ${message}${details}`);
      count += 1;
    }
  }
  return { text: lines.join('; '), count };
}

function extractComfyError(payload: unknown, fallbackText: string): { message: string; nodeErrors?: unknown; hasNodeErrors: boolean } {
  const reasons: string[] = [];
  let nodeErrors: unknown;
  let hasNodeErrors = false;

  if (isRecord(payload)) {
    if (isRecord(payload.node_errors) && Object.keys(payload.node_errors).length > 0) {
      nodeErrors = payload.node_errors;
      const described = describeNodeErrors(payload.node_errors);
      hasNodeErrors = described.count > 0;
      if (described.text) reasons.push(described.text);
    }
    const error = payload.error;
    if (typeof error === 'string' && error.trim()) {
      reasons.push(error.trim());
    } else if (isRecord(error)) {
      const message = typeof error.message === 'string' ? error.message : '';
      const details = typeof error.details === 'string' ? error.details : '';
      const type = typeof error.type === 'string' ? error.type : '';
      const combined = [message || type, details].filter(Boolean).join(': ');
      if (combined) reasons.push(combined);
    }
  }

  if (reasons.length === 0 && fallbackText.trim()) reasons.push(fallbackText.trim().slice(0, 500));
  return {
    message: reasons.join(' ') || 'ComfyUI отклонил запрос',
    nodeErrors,
    hasNodeErrors,
  };
}

function historyErrorMessage(entry: Record<string, unknown>): { nodeId: string; nodeType: string; message: string } | null {
  const status = isRecord(entry.status) ? entry.status : {};
  const messages = Array.isArray(status.messages) ? status.messages : [];
  for (const item of messages) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const [kind, rawData] = item;
    if (kind !== 'execution_error') continue;
    const data = isRecord(rawData) ? rawData : {};
    const nodeId = data.node_id !== undefined && data.node_id !== null ? String(data.node_id) : '?';
    const nodeType = typeof data.node_type === 'string' ? data.node_type : '';
    const exceptionMessage =
      typeof data.exception_message === 'string' && data.exception_message.trim()
        ? data.exception_message.trim()
        : typeof data.exception_type === 'string'
          ? data.exception_type
          : 'ошибка выполнения';
    return { nodeId, nodeType, message: exceptionMessage };
  }
  if (status.status_str === 'error') {
    return { nodeId: '?', nodeType: '', message: 'ошибка выполнения workflow' };
  }
  return null;
}

function extractOutputs(base: string, entry: Record<string, unknown>): ComfyOutputCandidate[] {
  const outputs: ComfyOutputCandidate[] = [];
  const seen = new Set<string>();
  const rawOutputs = entry.outputs;
  if (!isRecord(rawOutputs)) return outputs;

  for (const nodeOutput of Object.values(rawOutputs)) {
    if (!isRecord(nodeOutput)) continue;
    const images = nodeOutput.images;
    if (!Array.isArray(images)) continue;
    for (const rawImage of images) {
      if (!isRecord(rawImage)) continue;
      const filename = typeof rawImage.filename === 'string' ? rawImage.filename.trim() : '';
      if (!filename) continue;
      const subfolder = typeof rawImage.subfolder === 'string' ? rawImage.subfolder : '';
      const type = typeof rawImage.type === 'string' && rawImage.type ? rawImage.type : 'output';
      const key = `${type}/${subfolder}/${filename}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const params = new URLSearchParams({ filename, subfolder, type });
      outputs.push({ filename, subfolder, type, url: `${base}/view?${params.toString()}` });
    }
  }
  return outputs;
}

/* ------------------------------------------------------------------ */
/* Запуск workflow через HTTP API ComfyUI                              */
/* ------------------------------------------------------------------ */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Отправляет workflow в ComfyUI через `POST /prompt`, слушает прогресс по
 * WebSocket (`/ws?clientId=...`) и опрашивает `GET /history/{prompt_id}`,
 * пока задача не завершится. История — источник истины по результату.
 */
export function runComfyWorkflow(options: ComfyRunOptions): Promise<ComfyRunOutcome> {
  return new Promise<ComfyRunOutcome>((resolve, reject) => {
    let base: string;
    let wsUrl: string;
    try {
      base = normalizeBaseUrl(options.comfyUrl);
      wsUrl = socketUrl(base, options.clientId?.trim() || crypto.randomUUID());
    } catch (error) {
      reject(error);
      return;
    }

    const fetchImpl = options.fetchImpl ?? fetch;
    const WebSocketCtor: typeof WebSocket | undefined = options.WebSocketImpl ?? globalThis.WebSocket;
    const timeoutMs = Math.max(1, options.timeoutSec) * 1000;
    const pollMs = Math.max(25, options.pollIntervalMs ?? 700);
    const clientId = new URL(wsUrl).searchParams.get('clientId') || '';

    let settled = false;
    let cancelled = false;
    let promptId: string | null = null;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (socket) {
        const current = socket;
        socket = null;
        try {
          current.close();
        } catch {
          // Сокет уже закрыт — не страшно.
        }
      }
    };

    const finishResolve = (outcome: ComfyRunOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const emit = (event: ComfyEvent) => {
      if (settled) return;
      const update = mapComfyEvent(event);
      if (!update) return;
      try {
        options.onProgress?.(update);
      } catch {
        // Ошибки обработчика прогресса не должны ломать генерацию.
      }
    };

    const safePost = (url: string, body: unknown): Promise<unknown> => {
      try {
        return Promise.resolve(
          fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          }),
        ).catch(() => undefined);
      } catch {
        return Promise.resolve(undefined);
      }
    };

    const interruptRemote = () => {
      const target = promptId;
      void safePost(`${base}/interrupt`, target ? { prompt_id: target } : {});
      if (target) void safePost(`${base}/queue`, { delete: [target] });
    };

    const cancel = () => {
      if (settled || cancelled) return;
      cancelled = true;
      interruptRemote();
      finishReject(new AppError(409, 'COMFY_CANCELLED', 'Генерация отменена.'));
    };

    timer = setTimeout(() => {
      if (settled) return;
      interruptRemote();
      finishReject(
        new AppError(
          504,
          'COMFY_TIMEOUT',
          `Генерация не завершилась за ${options.timeoutSec} с. Увеличьте таймаут в настройках или проверьте, что ComfyUI запущен и не завис.`,
        ),
      );
    }, timeoutMs);

    options.onProcess?.(cancel);

    // WebSocket нужен только для прогресса; ошибки соединения не критичны,
    // потому что завершение всё равно определяется по /history.
    if (WebSocketCtor) {
      try {
        socket = new WebSocketCtor(wsUrl);
        socket.onmessage = (messageEvent: MessageEvent) => {
          if (settled) return;
          const raw = typeof messageEvent.data === 'string' ? messageEvent.data : '';
          const event = normalizeComfyMessage(raw);
          if (!event) return;
          const eventPromptId = typeof event.prompt_id === 'string' ? event.prompt_id : null;
          if (eventPromptId && promptId && eventPromptId !== promptId) return;
          if (event.type !== 'status' && event.type !== 'queued' && !promptId) return;
          emit(event);
        };
        socket.onerror = () => {
          // Игнорируем: опрос истории продолжает работать.
        };
      } catch {
        socket = null;
      }
    }

    const run = async (): Promise<void> => {
      // 1. Отправляем граф в очередь ComfyUI.
      let submitResponse: Response;
      try {
        submitResponse = await fetchImpl(`${base}/prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: options.workflow, client_id: clientId }),
          signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
        });
      } catch (error) {
        finishReject(
          new AppError(
            503,
            'COMFY_UNAVAILABLE',
            `Не удалось подключиться к ComfyUI по адресу ${base}. Проверьте, что сервер ComfyUI запущен и адрес в настройках указан верно.`,
            { cause: errorMessage(error) },
          ),
        );
        return;
      }
      if (settled) return;

      const responseText = await submitResponse.text().catch(() => '');
      let payload: unknown = null;
      if (responseText) {
        try {
          payload = JSON.parse(responseText);
        } catch {
          payload = null;
        }
      }

      if (!submitResponse.ok) {
        if (submitResponse.status === 400) {
          const info = extractComfyError(payload, responseText);
          if (info.hasNodeErrors) {
            finishReject(
              new AppError(
                400,
                'COMFY_INVALID_WORKFLOW',
                `ComfyUI отклонил workflow: ${info.message}`,
                { nodeErrors: info.nodeErrors },
              ),
            );
          } else {
            finishReject(
              new AppError(
                400,
                'COMFY_FAILED',
                `ComfyUI отклонил запрос (HTTP 400): ${info.message}`,
                { status: 400, nodeErrors: info.nodeErrors },
              ),
            );
          }
          return;
        }
        const info = extractComfyError(payload, responseText);
        finishReject(
          new AppError(
            502,
            'COMFY_FAILED',
            `ComfyUI вернул ошибку HTTP ${submitResponse.status}: ${info.message}`,
            { status: submitResponse.status, nodeErrors: info.nodeErrors },
          ),
        );
        return;
      }

      const responseRecord = isRecord(payload) ? payload : {};
      const receivedPromptId = typeof responseRecord.prompt_id === 'string' ? responseRecord.prompt_id : '';
      const nodeErrors = responseRecord.node_errors;

      if (!receivedPromptId) {
        if (isRecord(nodeErrors) && Object.keys(nodeErrors).length > 0) {
          const info = extractComfyError(payload, responseText);
          finishReject(
            new AppError(400, 'COMFY_INVALID_WORKFLOW', `ComfyUI отклонил workflow: ${info.message}`, {
              nodeErrors: info.nodeErrors,
            }),
          );
          return;
        }
        finishReject(
          new AppError(502, 'COMFY_FAILED', 'ComfyUI принял запрос, но не вернул идентификатор задачи (prompt_id).', {
            response: payload,
          }),
        );
        return;
      }

      promptId = receivedPromptId;
      emit({ type: 'queued' });

      // 2. Опрашиваем историю до появления результата.
      const historyUrl = `${base}/history/${encodeURIComponent(promptId)}`;
      while (!settled) {
        let response: Response | null = null;
        try {
          response = await fetchImpl(historyUrl, { signal: AbortSignal.timeout(POLL_FETCH_TIMEOUT_MS) });
        } catch (error) {
          if (settled) return;
          finishReject(
            new AppError(
              503,
              'COMFY_UNAVAILABLE',
              `Потеряна связь с ComfyUI по адресу ${base} во время генерации. Проверьте, что сервер запущен.`,
              { cause: errorMessage(error) },
            ),
          );
          return;
        }
        if (settled) return;

        if (response.ok) {
          let history: unknown = null;
          try {
            history = await response.json();
          } catch {
            history = null;
          }
          if (settled) return;
          if (isRecord(history) && isRecord(history[promptId])) {
            const entry = history[promptId] as Record<string, unknown>;
            const status = isRecord(entry.status) ? entry.status : {};
            const completed = typeof status.completed === 'boolean' ? status.completed : true;

            if (status.status_str === 'error') {
              const info = historyErrorMessage(entry);
              finishReject(
                new AppError(
                  502,
                  'COMFY_FAILED',
                  `Ошибка выполнения workflow в ComfyUI (узел ${info?.nodeId ?? '?'}${info?.nodeType ? ` · ${info.nodeType}` : ''}): ${info?.message ?? 'ошибка выполнения'}`,
                  { nodeId: info?.nodeId, nodeType: info?.nodeType },
                ),
              );
              return;
            }

            if (completed) {
              const outputs = extractOutputs(base, entry);
              finishResolve({ outputs, promptId });
              return;
            }
          }
        } else if (response.status === 404) {
          // Задача ещё не попала в историю — ждём дальше.
        }

        await sleep(pollMs);
      }
    };

    void run().catch((error: unknown) => {
      if (settled) return;
      finishReject(
        isAppErrorLike(error)
          ? error
          : new AppError(502, 'COMFY_FAILED', `Ошибка при работе с ComfyUI: ${errorMessage(error)}`),
      );
    });
  });
}

function isAppErrorLike(error: unknown): error is AppError {
  return error instanceof AppError;
}

/* ------------------------------------------------------------------ */
/* Проверка сервера из настроек                                        */
/* ------------------------------------------------------------------ */

export async function testComfyServer(comfyUrl: string, fetchImpl: typeof fetch = fetch): Promise<ComfyCheckResult> {
  const base = comfyUrl.trim().replace(/\/+$/, '');
  try {
    const response = await fetchImpl(`${base}/system_stats`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      return { ok: false, message: `ComfyUI ответил с ошибкой HTTP ${response.status} по адресу ${comfyUrl}.` };
    }
    const payload = (await response.json().catch(() => ({}))) as {
      system?: { comfyui_version?: string };
      devices?: Array<{ name?: string }>;
    };
    const version = payload.system?.comfyui_version;
    const device = payload.devices?.[0]?.name;
    return {
      ok: true,
      version,
      message: version
        ? `ComfyUI ${version} запущен${device ? ` · ${device}` : ''}`
        : `ComfyUI отвечает по адресу ${comfyUrl}`,
    };
  } catch {
    return {
      ok: false,
      message: `ComfyUI не отвечает по адресу ${comfyUrl}. Запустите сервер ComfyUI или проверьте адрес в настройках.`,
    };
  }
}
