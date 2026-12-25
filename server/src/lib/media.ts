import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR } from '../config.js';
import type { PostImage } from '../types.js';

/** Безопасно преобразует поле file из PostImage в абсолютный путь внутри media/. */
export function resolveMediaFile(file: string): string | null {
  if (!file) return null;
  const resolved = path.resolve(MEDIA_DIR, file);
  const root = path.resolve(MEDIA_DIR) + path.sep;
  if (!resolved.startsWith(root)) return null;
  return resolved;
}

export function deleteMediaFiles(images: PostImage[] | null | undefined): void {
  if (!images || images.length === 0) return;
  for (const image of images) {
    const filePath = resolveMediaFile(image.file);
    if (!filePath) continue;
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Файл уже удалён или недоступен — не считаем это ошибкой.
    }
  }
}

export function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}
