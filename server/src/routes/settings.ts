import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, parseBody } from '../http.js';
import { testComfyServer } from '../services/comfy.js';
import { fetchOpenAIModels, normalizeBaseUrl } from '../services/openai.js';
import {
  getPublicSettings,
  getResolvedSettings,
  normalizeComfyUrl,
  updateSettings,
} from '../services/settings.js';

export const settingsRouter = Router();

settingsRouter.get('/', (_req, res) => {
  res.json({ settings: getPublicSettings() });
});

const updateSchema = z.object({
  textModel: z.string().max(200).optional(),
  temperature: z.number().min(0).max(2).optional(),
  demoMode: z.boolean().optional(),
  comfyUrl: z.string().max(500).optional(),
  comfyTimeoutSec: z.number().min(30).max(3600).optional(),
  openaiBaseUrl: z.string().max(500).optional(),
  openaiApiKey: z.string().max(500).nullable().optional(),
  clearOpenaiKey: z.boolean().optional(),
});

settingsRouter.put('/', (req, res) => {
  const body = parseBody(updateSchema, req);
  const settings = updateSettings(body);
  res.json({ settings });
});

const testSchema = z.object({
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
});

settingsRouter.post(
  ['/test/openai', '/test/openrouter'],
  asyncRoute(async (req, res) => {
    const body = parseBody(testSchema, req);
    const current = getResolvedSettings();
    const baseUrl = normalizeBaseUrl(body.baseUrl ?? current.openaiBaseUrl);
    const apiKey = body.apiKey?.trim() || (baseUrl === current.openaiBaseUrl ? current.openaiApiKey : '');
    const models = await fetchOpenAIModels(baseUrl, apiKey);
    res.json({ ok: true, message: `API отвечает. Моделей в каталоге: ${models.length}.`, models });
  }),
);

const testComfySchema = z.object({
  comfyUrl: z.string().max(500).optional(),
  timeoutSec: z.number().min(30).max(3600).optional(),
});

settingsRouter.post(
  '/test/comfy',
  asyncRoute(async (req, res) => {
    const body = parseBody(testComfySchema, req);
    const current = getResolvedSettings();
    const comfyUrl = body.comfyUrl?.trim() ? normalizeComfyUrl(body.comfyUrl) : current.comfyUrl;
    const server = await testComfyServer(comfyUrl);
    res.json({
      ok: server.ok,
      server,
      comfyUrl,
    });
  }),
);

settingsRouter.get(
  ['/openai/models', '/openrouter/models'],
  asyncRoute(async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 40;
    const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 40;
    const settings = getResolvedSettings();

    let models;
    try {
      models = await fetchOpenAIModels(settings.openaiBaseUrl, settings.openaiApiKey);
    } catch (error) {
      // Каталог моделей — вспомогательная функция: интерфейс должен работать и без него.
      res.json({
        models: [],
        total: 0,
        defaultModel: settings.textModel,
        warning: error instanceof Error ? error.message : 'Не удалось загрузить список моделей.',
      });
      return;
    }

    const filtered = query
      ? models.filter((model) => `${model.id} ${model.name}`.toLowerCase().includes(query))
      : models;
    const sorted = [...filtered].sort((a, b) => {
      if (a.id === settings.textModel) return -1;
      if (b.id === settings.textModel) return 1;
      return a.id.localeCompare(b.id);
    });

    res.json({
      models: sorted.slice(0, limit),
      total: filtered.length,
      defaultModel: settings.textModel,
    });
  }),
);
