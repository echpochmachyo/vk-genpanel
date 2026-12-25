import fs from 'node:fs';
import path from 'node:path';
import { GENERATED_DIR } from '../config.js';
import { AppError, errorMessage, isAppError } from '../errors.js';
import { deleteMediaFiles } from '../lib/media.js';
import { delay, newId } from '../lib/text.js';
import {
  createJob,
  getJob,
  getPost,
  getRawCommunity,
  updateJob,
  updatePost,
} from '../store.js';
import type { Community, Job, Post, PostImage, Workflow } from '../types.js';
import {
  runComfyWorkflow,
  type ComfyOutputCandidate,
  type ComfyProgressUpdate,
} from './comfy.js';
import { createDemoImage } from './demo.js';
import { getResolvedSettings } from './settings.js';

const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

interface ActiveJob {
  communityId: string;
  postId: string;
  cancel: () => void;
}

const activeJobs = new Map<string, ActiveJob>();

export interface EnqueueImageJobInput {
  postId: string;
  workflow: Workflow;
  preparedWorkflow: Record<string, unknown>;
}

export function enqueueImageJob(input: EnqueueImageJobInput): Job {
  const post = getPost(input.postId);
  if (!post) throw new AppError(404, 'POST_NOT_FOUND', 'Пост не найден.');
  const jobId = newId();
  const job = createJob({
    id: jobId,
    postId: post.id,
    communityId: post.communityId,
    type: 'image',
    status: 'queued',
    progress: 2,
    stage: 'В очереди',
    message: 'Задача создана',
  });
  updatePost(post.id, { status: 'generating', publishError: null });

  // Небольшая задержка, чтобы ответ с jobId успел уйти клиенту до старта тяжёлой работы.
  setTimeout(() => {
    void executeJob(jobId, post.id, input.workflow, input.preparedWorkflow);
  }, 25);

  return job;
}

export function cancelJobsForCommunity(communityId: string): void {
  for (const [jobId, active] of activeJobs.entries()) {
    if (active.communityId === communityId) {
      active.cancel();
      activeJobs.delete(jobId);
    }
  }
}

export function cancelJobForPost(postId: string): void {
  for (const [jobId, active] of activeJobs.entries()) {
    if (active.postId === postId) {
      active.cancel();
      activeJobs.delete(jobId);
    }
  }
}

export function getActiveJobCount(): number {
  return activeJobs.size;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

function extFromFilename(filename: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(filename);
  return match ? match[1].toLowerCase() : '';
}

async function fetchImage(url: string): Promise<{ buffer: Buffer; contentType: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) {
    throw new AppError(502, 'COMFY_OUTPUT_DOWNLOAD_FAILED', `Не удалось скачать результат из ComfyUI (HTTP ${response.status}).`);
  }
  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_IMAGE_BYTES) {
    throw new AppError(502, 'COMFY_OUTPUT_TOO_LARGE', 'Результат генерации больше 30 МБ.');
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
    throw new AppError(502, 'COMFY_OUTPUT_TOO_LARGE', 'Результат генерации больше 30 МБ.');
  }
  return { buffer: Buffer.from(arrayBuffer), contentType };
}

async function saveComfyOutput(candidate: ComfyOutputCandidate): Promise<PostImage> {
  const filename = candidate.filename;
  let fetched: { buffer: Buffer; contentType: string };
  try {
    fetched = await fetchImage(candidate.url);
  } catch (error) {
    if (isAppError(error)) throw error;
    throw new AppError(
      502,
      'COMFY_OUTPUT_DOWNLOAD_FAILED',
      `Не удалось скачать результат из ComfyUI: ${errorMessage(error)}`,
    );
  }
  const buffer = fetched.buffer;
  const contentType = fetched.contentType;

  let ext = EXT_BY_MIME[contentType] || extFromFilename(filename);
  if (!ext) {
    if (contentType && !contentType.startsWith('image/')) {
      throw new AppError(502, 'COMFY_OUTPUT_INVALID', 'ComfyUI вернул файл, который не является изображением.');
    }
    ext = 'png';
  }
  if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
    throw new AppError(502, 'COMFY_OUTPUT_INVALID', 'ComfyUI вернул файл, который не является изображением.');
  }
  if (!EXT_BY_MIME[contentType] && !MIME_BY_EXT[ext]) {
    throw new AppError(502, 'COMFY_OUTPUT_INVALID', `Формат результата .${ext} не поддерживается как изображение.`);
  }
  if (!EXT_BY_MIME[contentType] && contentType && contentType !== 'application/octet-stream') {
    // Неизвестный image/* формат (например, avif) — сохраняем с расширением из файла.
  }

  const storedName = `${newId()}.${ext}`;
  const target = path.join(GENERATED_DIR, storedName);
  await fs.promises.writeFile(target, buffer);
  return {
    url: `/media/generated/${storedName}`,
    file: `generated/${storedName}`,
    width: null,
    height: null,
    originalFilename: filename || storedName,
  };
}

async function executeJob(
  jobId: string,
  postId: string,
  _workflow: Workflow,
  preparedWorkflow: Record<string, unknown>,
): Promise<void> {
  let newImages: PostImage[] = [];

  try {
    const post = getPost(postId);
    if (!post) throw new AppError(404, 'POST_NOT_FOUND', 'Пост был удалён.');
    const community = getRawCommunity(post.communityId);
    if (!community) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Паблик был удалён.');

    const settings = getResolvedSettings();
    updateJob(jobId, {
      status: 'running',
      progress: 5,
      stage: 'Подготовка',
      message: settings.demoMode ? 'Демо-режим: имитируем запуск ComfyUI' : 'Отправляем workflow в ComfyUI',
      error: null,
    });

    if (settings.demoMode) {
      updateJob(jobId, { progress: 18, stage: 'Демо-генерация', message: 'Разворачиваем композицию…' });
      await delay(650);
      updateJob(jobId, { progress: 44, stage: 'Сэмплирование', message: 'Шаг 11 из 24' });
      await delay(750);
      updateJob(jobId, { progress: 72, stage: 'Сэмплирование', message: 'Шаг 20 из 24' });
      await delay(550);
      updateJob(jobId, { progress: 90, stage: 'Сохранение результата', message: 'Почти готово…' });
      await delay(350);
      const fresh = getPost(postId);
      if (!fresh) throw new AppError(404, 'POST_NOT_FOUND', 'Пост был удалён.');
      const storedName = `${newId()}.png`;
      const { width, height } = createDemoImage(fresh.imagePrompt || fresh.topic, path.join(GENERATED_DIR, storedName));
      newImages = [
        {
          url: `/media/generated/${storedName}`,
          file: `generated/${storedName}`,
          width,
          height,
          originalFilename: storedName,
        },
      ];
    } else {
      let lastWriteAt = 0;
      const writeProgress = (update: ComfyProgressUpdate, force = false) => {
        const now = Date.now();
        if (!force && now - lastWriteAt < 250) return;
        lastWriteAt = now;
        updateJob(jobId, {
          status: 'running',
          ...(typeof update.progress === 'number' ? { progress: Math.max(8, Math.min(96, update.progress)) } : {}),
          ...(update.stage ? { stage: update.stage } : {}),
          ...(update.message ? { message: update.message } : {}),
        });
      };

      const outcome = await runComfyWorkflow({
        comfyUrl: settings.comfyUrl,
        timeoutSec: settings.comfyTimeoutSec,
        workflow: preparedWorkflow,
        onProgress: (update) => writeProgress(update),
        onProcess: (cancel) => {
          activeJobs.set(jobId, { communityId: post.communityId, postId: post.id, cancel });
        },
      });

      if (outcome.outputs.length === 0) {
        throw new AppError(
          502,
          'COMFY_NO_OUTPUT',
          'Workflow завершился, но не вернул изображений. Добавьте в граф узел сохранения изображения (например, SaveImage) и убедитесь, что он подключён к результату.',
        );
      }

      writeProgress({ progress: 96, stage: 'Загрузка результата', message: 'Скачиваем изображение из ComfyUI…' }, true);
      let lastError: unknown = null;
      for (const candidate of outcome.outputs.slice(0, MAX_IMAGES)) {
        try {
          newImages.push(await saveComfyOutput(candidate));
        } catch (error) {
          lastError = error;
          console.warn(`[jobs] Не удалось сохранить результат ${candidate.filename}: ${errorMessage(error)}`);
        }
      }
      if (newImages.length === 0) {
        throw lastError instanceof AppError
          ? lastError
          : new AppError(
              502,
              'COMFY_OUTPUT_DOWNLOAD_FAILED',
              `Не удалось сохранить изображения из ComfyUI: ${errorMessage(lastError) || 'неизвестная ошибка'}`,
            );
      }
    }

    const currentPost = getPost(postId);
    if (!currentPost) {
      // Паблик и пост удалили, пока шла генерация.
      deleteMediaFiles(newImages);
      return;
    }
    const oldImages = currentPost.images;
    updatePost(postId, { images: newImages, status: 'ready', publishError: null });
    deleteMediaFiles(oldImages.filter((old) => !newImages.some((fresh) => fresh.file === old.file)));

    updateJob(jobId, {
      status: 'succeeded',
      progress: 100,
      stage: 'Готово',
      message: newImages.length > 1 ? `Готово: ${newImages.length} изображения` : 'Изображение готово',
      error: null,
      result: { postId, images: newImages },
    });
  } catch (error) {
    const appError = isAppError(error)
      ? error
      : new AppError(500, 'IMAGE_JOB_FAILED', `Непредвиденная ошибка генерации: ${errorMessage(error)}`);
    if (!isAppError(error)) console.error('[jobs] image job failed', error);

    const cancelled = appError.code === 'COMFY_CANCELLED';
    updateJob(jobId, {
      status: 'failed',
      stage: cancelled ? 'Отменено' : 'Ошибка',
      message: cancelled ? 'Генерация отменена' : 'Не удалось сгенерировать изображение',
      error: appError.message,
    });

    const fresh = getPost(postId);
    if (fresh && fresh.status === 'generating') {
      updatePost(postId, { status: fresh.images.length > 0 ? 'ready' : 'draft' });
    }
  } finally {
    activeJobs.delete(jobId);
  }
}

export function isPostBusy(post: Post): boolean {
  return post.status === 'generating' || post.status === 'publishing';
}

export function getJobWithPost(jobId: string): { job: Job | null; community: Community | null } {
  const job = getJob(jobId);
  const community = job ? getRawCommunity(job.communityId) : null;
  if (!community) return { job, community: null };
  const { tokenEncrypted: _token, ...publicCommunity } = community;
  return { job, community: publicCommunity };
}
