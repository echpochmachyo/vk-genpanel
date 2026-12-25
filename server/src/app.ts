import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { MEDIA_DIR, WEB_DIST_DIR } from './config.js';
import { AppError, isAppError, toErrorBody } from './errors.js';
import { communitiesRouter } from './routes/communities.js';
import { demoRouter } from './routes/demo.js';
import { postsRouter } from './routes/posts.js';
import { settingsRouter } from './routes/settings.js';
import { workflowsRouter } from './routes/workflows.js';
import { getPublicSettings } from './services/settings.js';
import {
  findDemoCommunity,
  getDefaultWorkflow,
  listCommunities,
  listWorkflows,
} from './store.js';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'genpanel', version: '1.0.0' });
  });

  app.get('/api/bootstrap', (_req, res) => {
    res.json({
      settings: getPublicSettings(),
      communities: listCommunities(),
      workflows: listWorkflows(),
      defaultWorkflowId: getDefaultWorkflow()?.id ?? null,
      demoCommunity: findDemoCommunity(),
    });
  });

  app.use('/api/settings', settingsRouter);
  app.use('/api/demo', demoRouter);
  app.use('/api/communities', communitiesRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api', postsRouter);

  // Сгенерированные изображения
  app.use(
    '/media',
    express.static(MEDIA_DIR, {
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
      maxAge: '7d',
      immutable: true,
    }),
  );
  app.use('/media', (_req, _res, next) => {
    next(new AppError(404, 'MEDIA_NOT_FOUND', 'Файл не найден.'));
  });

  // Неизвестные API-маршруты
  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Метод API не найден.'));
  });

  const indexHtml = path.join(WEB_DIST_DIR, 'index.html');
  const hasWebBuild = fs.existsSync(indexHtml);

  if (hasWebBuild) {
    app.use(express.static(WEB_DIST_DIR, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        name: 'GenPanel API',
        hint: 'Интерфейс ещё не собран. Запустите «npm run build» и перезапустите сервер или используйте «npm run dev» (Vite на http://localhost:5173).',
        health: '/api/health',
      });
    });
    app.use((_req, _res, next) => {
      next(new AppError(404, 'NOT_FOUND', 'Ресурс не найден.'));
    });
  }

  // Обработчик ошибок
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }

    if (isAppError(error)) {
      res.status(error.status).json(toErrorBody(error));
      return;
    }

    const anyError = error as { type?: string; status?: number; message?: string };
    if (anyError?.type === 'entity.too.large' || anyError?.status === 413) {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Запрос слишком большой. Максимальный размер — 6 МБ.' },
      });
      return;
    }
    if (anyError?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Тело запроса не является корректным JSON.' },
      });
      return;
    }

    console.error('[api] Необработанная ошибка:', error);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Внутренняя ошибка сервера. Попробуйте ещё раз или посмотрите логи сервера.',
      },
    });
  });

  return app;
}
