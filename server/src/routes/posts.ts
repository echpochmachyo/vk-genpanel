import fs from 'node:fs';
import { Router } from 'express';
import { z } from 'zod';
import { LENGTH_IDS } from '../constants.js';
import { getAppSecret } from '../config.js';
import { AppError, errorMessage, isAppError } from '../errors.js';
import { asyncRoute, param, parseBody } from '../http.js';
import { decryptSecret } from '../lib/crypto.js';
import { inspectImageMetadata, stripImageMetadata, type ExifReport } from '../lib/exif.js';
import { deleteMediaFiles, resolveMediaFile } from '../lib/media.js';
import { delay, newId, nowIso } from '../lib/text.js';
import { buildDemoPost } from '../services/demo.js';
import {
  cancelJobForPost,
  enqueueImageJob,
} from '../services/imageJobs.js';
import { generatePost } from '../services/openai.js';
import { getResolvedSettings } from '../services/settings.js';
import { publishToVk } from '../services/vk.js';
import { prepareWorkflowRun } from '../services/workflowRunner.js';
import {
  createPost,
  deletePost,
  getCommunity,
  getDefaultWorkflow,
  getLatestJobForPost,
  getPost,
  getRawCommunity,
  getWorkflow,
  listPosts,
  listWorkflows,
  recentPostSnippets,
  updatePost,
} from '../store.js';
import type { Community, Post, PostImage, RawCommunity, Workflow } from '../types.js';

export const postsRouter = Router();

const DEFAULT_NEGATIVE_PROMPT =
  'text, letters, typography, watermark, logo, blurry, low quality, deformed, extra fingers';

function requireCommunity(communityId: string): Community {
  const community = getCommunity(communityId);
  if (!community) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
  return community;
}

function requireRawCommunity(communityId: string): RawCommunity {
  const community = getRawCommunity(communityId);
  if (!community) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
  return community;
}

function requirePost(postId: string): Post {
  const post = getPost(postId);
  if (!post) throw new AppError(404, 'POST_NOT_FOUND', 'Пост не найден.');
  return post;
}

function ensureDemoCommunityAvailable(community: Pick<Community, 'isDemo'>, demoMode: boolean): void {
  if (community.isDemo && !demoMode) {
    throw new AppError(
      409,
      'DEMO_MODE_DISABLED',
      'Демо-паблик работает только в демо-режиме. Включите демо-режим в настройках или добавьте реальный паблик.',
    );
  }
}

function ensureEditable(post: Post): void {
  if (post.status === 'published') {
    throw new AppError(409, 'POST_PUBLISHED', 'Пост уже опубликован и доступен только для просмотра.');
  }
  if (post.status === 'publishing') {
    throw new AppError(409, 'POST_PUBLISHING', 'Пост сейчас публикуется. Дождитесь завершения.');
  }
}

/* ------------------------------------------------------------------ */
/* Список и генерация текста                                           */
/* ------------------------------------------------------------------ */

postsRouter.get('/communities/:id/posts', (req, res) => {
  const communityId = param(req, 'id');
  requireCommunity(communityId);
  res.json({ posts: listPosts(communityId) });
});

const manualSchema = z.object({
  postText: z.string().max(20000).default(''),
  imagePrompt: z.string().max(5000).default(''),
}).refine(data => Boolean(data.postText.trim() || data.imagePrompt.trim()), 'Введите текст поста или промпт для иллюстрации.');

postsRouter.post('/communities/:id/posts', (req, res) => {
  const community = requireCommunity(param(req, 'id'));
  const { postText, imagePrompt } = parseBody(manualSchema, req);
  const { demoMode } = getResolvedSettings();
  ensureDemoCommunityAvailable(community, demoMode);
  const workflow = getWorkflowForCommunity(community, null);
  const topic = Array.from((postText.trim() || imagePrompt.trim()).split(/\r?\n/)[0]).slice(0, 100).join('');
  const post = createPost({
    id: newId(), communityId: community.id, topic, postText, imagePrompt,
    model: 'manual', length: 'manual', useSystemPrompt: false,
    negativePrompt: DEFAULT_NEGATIVE_PROMPT,
    workflowId: workflow?.id ?? null, workflowName: workflow?.name ?? null,
  });
  res.status(201).json({ post, demoMode });
});

const generateSchema = z.object({
  topic: z.string().trim().min(3, 'Опишите тему поста хотя бы в двух словах.').max(2000, 'Бриф слишком длинный (максимум 2000 знаков).'),
  length: z.enum(LENGTH_IDS).default('medium'),
  /** false — создать пост в обход системного промпта из настроек. */
  useSystemPrompt: z.boolean().default(true),
  model: z.string().max(200).optional(),
});

postsRouter.post(
  '/communities/:id/posts/generate',
  asyncRoute(async (req, res) => {
    const communityId = param(req, 'id');
    const community = requireCommunity(communityId);
    const body = parseBody(generateSchema, req);
    const settings = getResolvedSettings();
    ensureDemoCommunityAvailable(community, settings.demoMode);

    const topic = body.topic.trim();
    const model = body.model?.trim() || settings.textModel;
    const recentPosts = recentPostSnippets(community.id);

    let generated: { postText: string; imagePrompt: string };
    if (settings.demoMode) {
      await delay(900);
      generated = buildDemoPost({
        communityName: community.name,
        topic,
        length: body.length,
        useSystemPrompt: body.useSystemPrompt,
      });
    } else {
      generated = await generatePost({
        baseUrl: settings.openaiBaseUrl,
        apiKey: settings.openaiApiKey,
        model,
        communityName: community.name,
        topic,
        length: body.length,
        temperature: settings.temperature,
        recentPosts,
        systemPrompt: community.systemPrompt,
        useSystemPrompt: body.useSystemPrompt,
      });
    }

    const workflow = getWorkflowForCommunity(community, null);
    const post = createPost({
      id: newId(),
      communityId: community.id,
      topic,
      length: body.length,
      useSystemPrompt: body.useSystemPrompt,
      model: settings.demoMode ? 'demo' : model,
      postText: generated.postText,
      imagePrompt: generated.imagePrompt,
      negativePrompt: DEFAULT_NEGATIVE_PROMPT,
      workflowId: workflow?.id ?? null,
      workflowName: workflow?.name ?? null,
    });

    res.status(201).json({ post, demoMode: settings.demoMode });
  }),
);

/* ------------------------------------------------------------------ */
/* Один пост                                                           */
/* ------------------------------------------------------------------ */

postsRouter.get('/posts/:id', (req, res) => {
  const post = requirePost(param(req, 'id'));
  res.json({ post, job: getLatestJobForPost(post.id) });
});

const patchSchema = z.object({
  postText: z.string().max(20000, 'Текст поста слишком длинный.').optional(),
  imagePrompt: z.string().max(5000, 'Промпт слишком длинный.').optional(),
  negativePrompt: z.string().max(3000, 'Негативный промпт слишком длинный.').optional(),
  workflowId: z.string().max(200).nullable().optional(),
});

postsRouter.patch('/posts/:id', (req, res) => {
  const post = requirePost(param(req, 'id'));
  const body = parseBody(patchSchema, req);
  ensureEditable(post);

  const patch: Parameters<typeof updatePost>[1] = {};
  if (body.postText !== undefined) patch.postText = body.postText;
  if (body.imagePrompt !== undefined) patch.imagePrompt = body.imagePrompt;
  if (body.negativePrompt !== undefined) patch.negativePrompt = body.negativePrompt;
  if (body.workflowId !== undefined) {
    if (body.workflowId === null || body.workflowId === '') {
      patch.workflowId = null;
      patch.workflowName = null;
    } else {
      const workflow = getWorkflow(body.workflowId);
      if (!workflow) throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Выбранный workflow не найден в библиотеке.');
      patch.workflowId = workflow.id;
      patch.workflowName = workflow.name;
    }
  }

  const updated = updatePost(post.id, patch);
  res.json({ post: updated });
});

postsRouter.delete('/posts/:id', (req, res) => {
  const post = requirePost(param(req, 'id'));
  if (post.status === 'publishing') {
    throw new AppError(409, 'POST_PUBLISHING', 'Пост сейчас публикуется. Дождитесь завершения, чтобы удалить его.');
  }
  cancelJobForPost(post.id);
  deleteMediaFiles(post.images);
  deletePost(post.id);
  res.json({ ok: true });
});

postsRouter.get('/posts/:id/job', (req, res) => {
  const post = requirePost(param(req, 'id'));
  const job = getLatestJobForPost(post.id);
  res.json({ job: job ?? null, post });
});

/* ------------------------------------------------------------------ */
/* EXIF и метаданные изображений                                       */
/* ------------------------------------------------------------------ */

interface PostExifImage {
  index: number;
  url: string;
  originalFilename: string | null;
  report: ExifReport;
}

function requireImageFile(image: PostImage): { filePath: string; buffer: Buffer } {
  const filePath = resolveMediaFile(image.file);
  if (!filePath) {
    throw new AppError(400, 'IMAGE_FILE_MISSING', 'Файл изображения не найден. Сгенерируйте изображение заново.');
  }
  try {
    return { filePath, buffer: fs.readFileSync(filePath) };
  } catch {
    throw new AppError(400, 'IMAGE_FILE_MISSING', 'Файл изображения не найден. Сгенерируйте изображение заново.');
  }
}

function buildExifImages(images: PostImage[]): PostExifImage[] {
  return images.map((image, index) => {
    const { buffer } = requireImageFile(image);
    return {
      index,
      url: image.url,
      originalFilename: image.originalFilename ?? null,
      report: inspectImageMetadata(buffer),
    };
  });
}

postsRouter.get('/posts/:id/exif', (req, res) => {
  const post = requirePost(param(req, 'id'));
  res.json({ images: buildExifImages(post.images) });
});

postsRouter.post('/posts/:id/exif/clear', (req, res) => {
  const post = requirePost(param(req, 'id'));
  ensureEditable(post);
  if (post.status === 'generating') {
    throw new AppError(409, 'POST_BUSY_GENERATING', 'Сначала дождитесь завершения генерации изображения.');
  }
  if (post.images.length === 0) {
    throw new AppError(400, 'IMAGE_REQUIRED', 'В посте нет изображений — очищать нечего.');
  }

  // Сначала убеждаемся, что все файлы на месте, затем очищаем их на месте.
  const files = post.images.map((image) => requireImageFile(image));
  for (const file of files) {
    const stripped = stripImageMetadata(file.buffer);
    if (!stripped.changed) continue;
    try {
      fs.writeFileSync(file.filePath, stripped.buffer);
    } catch (error) {
      throw new AppError(500, 'IMAGE_WRITE_FAILED', `Не удалось сохранить очищенное изображение: ${errorMessage(error)}`);
    }
  }

  const fresh = requirePost(post.id);
  res.json({ post: fresh, images: buildExifImages(fresh.images) });
});

/* ------------------------------------------------------------------ */
/* Генерация изображения                                               */
/* ------------------------------------------------------------------ */

function getWorkflowForCommunity(community: Community, requestedWorkflowId: string | null): Workflow | null {
  const candidates = [
    requestedWorkflowId,
    community.defaultWorkflowId,
  ];
  for (const id of candidates) {
    if (!id) continue;
    const workflow = getWorkflow(id);
    if (workflow) return workflow;
  }
  // Если workflow по умолчанию для сообщества был удалён, берём первый доступный.
  const fallback = getDefaultWorkflow();
  if (fallback) return fallback;
  // На случай, если флаг default не выставлен ни у одного workflow.
  const list = listWorkflowsSafe();
  return list[0] ?? null;
}

function listWorkflowsSafe(): Workflow[] {
  return listWorkflows();
}

const generateImageSchema = z.object({
  workflowId: z.string().max(200).nullable().optional(),
  imagePrompt: z.string().max(5000).optional(),
  negativePrompt: z.string().max(3000).optional(),
});

postsRouter.post(
  '/posts/:id/generate-image',
  asyncRoute(async (req, res) => {
    const post = requirePost(param(req, 'id'));
    const body = parseBody(generateImageSchema, req);
    ensureEditable(post);

    if (post.status === 'generating') {
      throw new AppError(409, 'IMAGE_ALREADY_GENERATING', 'Изображение для этого поста уже генерируется. Дождитесь завершения.');
    }

    const community = requireCommunity(post.communityId);
    const settings = getResolvedSettings();
    ensureDemoCommunityAvailable(community, settings.demoMode);

    const requestedWorkflowId = body.workflowId ?? post.workflowId ?? null;
    const workflow = getWorkflowForCommunity(community, requestedWorkflowId);
    if (!workflow) {
      throw new AppError(
        400,
        'WORKFLOW_REQUIRED',
        'В библиотеке нет ни одного workflow. Добавьте JSON-workflow из ComfyUI на странице «Workflow».',
      );
    }

    const imagePrompt = (body.imagePrompt ?? post.imagePrompt).trim();
    if (!imagePrompt) {
      throw new AppError(400, 'IMAGE_PROMPT_REQUIRED', 'Добавьте промпт для генерации изображения.');
    }
    const negativePrompt = (body.negativePrompt ?? post.negativePrompt).trim();

    let prepared: Record<string, unknown>;
    if (settings.demoMode) {
      // В демо-режиме файл workflow всё равно проверяем, чтобы библиотека оставалась рабочей.
      // Если файл недоступен, демо всё равно сгенерирует картинку своим генератором.
      try {
        prepared = prepareWorkflowRun(workflow, imagePrompt, negativePrompt);
      } catch {
        prepared = {};
      }
    } else {
      prepared = prepareWorkflowRun(workflow, imagePrompt, negativePrompt);
    }

    updatePost(post.id, {
      imagePrompt,
      negativePrompt,
      workflowId: workflow.id,
      workflowName: workflow.name,
      publishError: null,
    });

    const job = enqueueImageJob({ postId: post.id, workflow, preparedWorkflow: prepared });
    const fresh = requirePost(post.id);
    res.status(202).json({ job, post: fresh });
  }),
);

/* ------------------------------------------------------------------ */
/* Публикация                                                          */
/* ------------------------------------------------------------------ */

const publishSchema = z.object({
  postText: z.string().max(20000).optional(),
});

postsRouter.post(
  '/posts/:id/publish',
  asyncRoute(async (req, res) => {
    const post = requirePost(param(req, 'id'));
    const body = parseBody(publishSchema, req);

    if (post.status === 'published') {
      throw new AppError(409, 'POST_PUBLISHED', 'Этот пост уже опубликован.');
    }
    if (post.status === 'publishing') {
      throw new AppError(409, 'POST_PUBLISHING', 'Публикация уже идёт. Дождитесь завершения.');
    }
    if (post.status === 'generating') {
      throw new AppError(409, 'POST_BUSY_GENERATING', 'Сначала дождитесь завершения генерации изображения.');
    }

    const community = requireRawCommunity(post.communityId);
    const settings = getResolvedSettings();
    ensureDemoCommunityAvailable(community, settings.demoMode);
    if (!settings.demoMode && (!community.tokenEncrypted || community.vkGroupId <= 0)) {
      throw new AppError(400, 'VK_TOKEN_REQUIRED', 'Выберите ручную публикацию или войдите через VK ID для автоматической отправки.');
    }

    const postText = (body.postText ?? post.postText).trim();
    if (!postText) {
      throw new AppError(400, 'TEXT_REQUIRED', 'Добавьте текст перед публикацией.');
    }
    if (post.images.length === 0) {
      throw new AppError(400, 'IMAGE_REQUIRED', 'Сначала сгенерируйте изображение — без него публикация недоступна.');
    }

    const imagePaths: string[] = [];
    if (!settings.demoMode) {
      for (const image of post.images) {
        const filePath = resolveMediaFile(image.file);
        if (!filePath) {
          throw new AppError(400, 'IMAGE_FILE_MISSING', 'Файл изображения не найден. Сгенерируйте изображение заново.');
        }
        imagePaths.push(filePath);
      }
    }

    updatePost(post.id, { postText, status: 'publishing', publishError: null });

    try {
      if (settings.demoMode) {
        await delay(1000);
        const fakePostId = 10000 + (Math.floor(Date.now() / 1000) % 900000);
        const ownerId = community.ownerId < 0 ? community.ownerId : -Math.abs(community.vkGroupId);
        const vkPostUrl = `https://vk.com/wall${ownerId}_${fakePostId}`;
        const published = updatePost(post.id, {
          status: 'published',
          vkPostId: fakePostId,
          vkPostUrl,
          publishedAt: nowIso(),
          publishError: null,
        });
        res.json({ post: published, demoMode: true });
        return;
      }

      let token: string;
      try {
        token = decryptSecret(community.tokenEncrypted, getAppSecret());
      } catch {
        throw new AppError(
          400,
          'VK_TOKEN_DECRYPT_FAILED',
          'Не удалось расшифровать токен VK. Повторите вход через VK ID, нажав значок ключа рядом с названием паблика.',
        );
      }

      const result = await publishToVk({
        token,
        groupId: community.vkGroupId,
        ownerId: community.ownerId < 0 ? community.ownerId : -Math.abs(community.vkGroupId),
        message: postText,
        imagePaths,
        guid: newId(),
      });

      const ownerId = community.ownerId < 0 ? community.ownerId : -Math.abs(community.vkGroupId);
      const vkPostUrl = `https://vk.com/wall${ownerId}_${result.postId}`;
      const published = updatePost(post.id, {
        status: 'published',
        vkPostId: result.postId,
        vkPostUrl,
        publishedAt: nowIso(),
        publishError: null,
      });
      res.json({ post: published, demoMode: false, attachments: result.attachments });
    } catch (error) {
      const message = isAppError(error) ? error.message : `Не удалось опубликовать пост: ${errorMessage(error)}`;
      if (getPost(post.id)) {
        updatePost(post.id, {
          status: 'ready',
          publishError: message.slice(0, 2000),
        });
      }
      throw error;
    }
  }),
);
