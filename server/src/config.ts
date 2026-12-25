import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
export const WORKFLOWS_DIR = path.join(DATA_DIR, 'workflows');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const GENERATED_DIR = path.join(MEDIA_DIR, 'generated');
export const DB_PATH = path.join(DATA_DIR, 'genpanel.db');
export const EXAMPLE_WORKFLOW_PATH = path.join(ROOT, 'examples', 'workflows', 'sdxl-text2img-api.json');
export const WEB_DIST_DIR = path.join(ROOT, 'dist', 'web');

export const PORT = Number(process.env.PORT || 3001);
export const IS_PROD = process.env.NODE_ENV === 'production';

export const VK_API_BASE = (process.env.VK_API_BASE || 'https://api.vk.ru/method').replace(/\/+$/, '');
export const VK_API_VERSION = process.env.VK_API_VERSION || '5.199';

export function ensureDataDirs(): void {
  for (const dir of [DATA_DIR, WORKFLOWS_DIR, TMP_DIR, GENERATED_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

let cachedSecret: string | undefined;

/** Секрет для шифрования секретов в БД: APP_SECRET или data/.secret. */
export function getAppSecret(): string {
  if (cachedSecret) return cachedSecret;
  const fromEnv = process.env.APP_SECRET?.trim();
  if (fromEnv) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  const secretPath = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing) {
      cachedSecret = existing;
      return cachedSecret;
    }
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  cachedSecret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, cachedSecret, { encoding: 'utf8', mode: 0o600 });
  return cachedSecret;
}
