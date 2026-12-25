import { getAppSecret, VK_API_VERSION } from '../config.js';
import { db } from '../db.js';
import { AppError } from '../errors.js';
import { decryptSecret, encryptSecret, secretHint } from '../lib/crypto.js';
import { deleteDbSetting, getAllDbSettings, setDbSetting } from '../store.js';
import { DEFAULT_SYSTEM_PROMPT, normalizeBaseUrl } from './openai.js';

export const MAX_SYSTEM_PROMPT_LENGTH = 8000;

const DEFAULTS = {
  comfyUrl: (process.env.COMFY_URL?.trim() || 'http://127.0.0.1:8188').replace(/\/+$/, ''),
  comfyTimeoutSec: clampNumber(Number(process.env.COMFY_TIMEOUT_SEC), 30, 3600, 600),
  temperature: 0.8,
  demoMode: process.env.DEMO_MODE === 'true' || process.env.DEMO_MODE === '1',
};

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export interface PublicSettings {
  openaiBaseUrl: string;
  openaiKeySet: boolean;
  openaiKeyHint: string | null;
  textModel: string;
  temperature: number;
  demoMode: boolean;
  /** Встроенный системный промпт — чтобы интерфейс мог предложить сброс. */
  defaultSystemPrompt: string;
  comfyUrl: string;
  comfyTimeoutSec: number;
  vkApiVersion: string;
}

export interface ResolvedSettings extends PublicSettings {
  openaiApiKey: string;
}

export function getResolvedSettings(): ResolvedSettings {
  const stored = getAllDbSettings();

  const legacy = !stored.openai_base_url && !process.env.OPENAI_BASE_URL?.trim() && !process.env.OPENAI_API_KEY?.trim() &&
    Boolean(stored.openrouter_api_key || process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_BASE || process.env.OPENROUTER_MODEL);
  const envUrl = legacy ? process.env.OPENROUTER_API_BASE?.trim() || 'https://openrouter.ai/api/v1' : process.env.OPENAI_BASE_URL?.trim();
  let openaiBaseUrl = stored.openai_base_url ?? '';
  if (!openaiBaseUrl && envUrl) {
    try {
      openaiBaseUrl = normalizeBaseUrl(envUrl);
    } catch {
      // Оставляем настройки доступными для исправления некорректного URL из .env.
      openaiBaseUrl = '';
    }
  }
  const envKey = legacy ? process.env.OPENROUTER_API_KEY : process.env.OPENAI_API_KEY;
  let openaiApiKey = openaiBaseUrl && !stored.openai_base_url ? envKey?.trim() || '' : '';
  const payload = openaiBaseUrl ? stored.openai_api_key ?? (legacy ? stored.openrouter_api_key : undefined) : undefined;
  if (payload !== undefined) {
    if (!payload) {
      openaiApiKey = '';
    } else {
      try {
        openaiApiKey = decryptSecret(payload, getAppSecret());
      } catch {
        openaiApiKey = '';
      }
    }
  }

  const textModel = stored.text_model?.trim() || process.env.OPENAI_MODEL?.trim() ||
    (legacy ? process.env.OPENROUTER_MODEL?.trim() || 'openai/gpt-6-luna' : '');
  const temperature = clampNumber(Number(stored.temperature), 0, 2, DEFAULTS.temperature);
  const demoMode = parseBool(stored.demo_mode, DEFAULTS.demoMode);
  const comfyUrl = (stored.comfy_url?.trim() || DEFAULTS.comfyUrl).replace(/\/+$/, '');
  const comfyTimeoutSec = clampNumber(Number(stored.comfy_timeout_sec), 30, 3600, DEFAULTS.comfyTimeoutSec);

  return {
    openaiBaseUrl,
    openaiKeySet: Boolean(openaiApiKey),
    openaiKeyHint: secretHint(openaiApiKey),
    openaiApiKey,
    textModel,
    temperature,
    demoMode,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
    comfyUrl,
    comfyTimeoutSec,
    vkApiVersion: VK_API_VERSION,
  };
}

export function getPublicSettings(): PublicSettings {
  const { openaiApiKey: _key, ...publicPart } = getResolvedSettings();
  return publicPart;
}

export function normalizeComfyUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppError(400, 'INVALID_COMFY_URL', 'Адрес ComfyUI должен быть полным URL, например http://127.0.0.1:8188');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError(400, 'INVALID_COMFY_URL', 'Адрес ComfyUI должен начинаться с http:// или https://');
  }
  return trimmed;
}

export interface SettingsUpdate {
  textModel?: string;
  temperature?: number;
  demoMode?: boolean;
  comfyUrl?: string;
  comfyTimeoutSec?: number;
  openaiBaseUrl?: string;
  /** Новый ключ API. Пустая строка / undefined — не менять. */
  openaiApiKey?: string | null;
  /** Удалить сохранённый ключ (включая ключ из переменной окружения). */
  clearOpenaiKey?: boolean;
}

export function updateSettings(input: SettingsUpdate): PublicSettings {
  db.exec('SAVEPOINT update_settings');
  try {
    const settings = applySettings(input);
    db.exec('RELEASE update_settings');
    return settings;
  } catch (error) {
    db.exec('ROLLBACK TO update_settings; RELEASE update_settings');
    throw error;
  }
}

function applySettings(input: SettingsUpdate): PublicSettings {
  const current = getResolvedSettings();
  const baseUrl = input.openaiBaseUrl === undefined ? current.openaiBaseUrl : normalizeBaseUrl(input.openaiBaseUrl);
  const changed = baseUrl !== current.openaiBaseUrl;
  const key = input.openaiApiKey?.trim();
  if (changed && current.openaiKeySet && !key && !input.clearOpenaiKey) {
    throw new AppError(400, 'OPENAI_KEY_MISSING', 'Для нового адреса введите ключ заново или удалите сохранённый ключ.');
  }
  if (key && !baseUrl) throw new AppError(400, 'INVALID_OPENAI_URL', 'Укажите базовый URL API.');
  if (typeof input.textModel === 'string') {
    const model = input.textModel.trim();
    if (!model) throw new AppError(400, 'VALIDATION_ERROR', 'Укажите модель.');
    if (model.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Слишком длинное название модели.');
    setDbSetting('text_model', model);
  }
  if (typeof input.temperature === 'number') {
    setDbSetting('temperature', String(clampNumber(input.temperature, 0, 2, DEFAULTS.temperature)));
  }
  if (typeof input.demoMode === 'boolean') {
    setDbSetting('demo_mode', input.demoMode ? 'true' : 'false');
  }
  if (typeof input.comfyUrl === 'string') {
    setDbSetting('comfy_url', normalizeComfyUrl(input.comfyUrl));
  }
  if (typeof input.comfyTimeoutSec === 'number') {
    if (!Number.isFinite(input.comfyTimeoutSec)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Некорректный таймаут генерации.');
    }
    setDbSetting('comfy_timeout_sec', String(Math.round(clampNumber(input.comfyTimeoutSec, 30, 3600, 600))));
  }
  if (key || changed || input.clearOpenaiKey) {
    if (!changed && !input.textModel && current.textModel) setDbSetting('text_model', current.textModel);
    setDbSetting('openai_api_key', key ? encryptSecret(key, getAppSecret()) : '');
    setDbSetting('openai_base_url', baseUrl);
    deleteDbSetting('openrouter_api_key');
  }
  return getPublicSettings();
}

/** Удалить настройку (используется только при обслуживании). */
export function resetSetting(key: string): void {
  deleteDbSetting(key);
}
