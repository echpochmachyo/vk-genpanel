import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { AppError, errorMessage } from '../errors.js';

const DEFAULT_API_BASE = (process.env.VK_API_BASE || 'https://api.vk.ru/method').replace(/\/+$/, '');
const DEFAULT_API_VERSION = process.env.VK_API_VERSION || '5.199';

interface VkErrorPayload {
  error_code?: number;
  error_msg?: string;
}

function mapVkError(method: string, error: VkErrorPayload): AppError {
  const code = Number(error.error_code ?? 0);
  const raw = error.error_msg || 'неизвестная ошибка';
  const details = { vkCode: code, vkMessage: raw, method };
  const friendly: Record<number, string> = {
    5: 'VK отклонил ключ доступа. Проверьте срок действия пользовательского токена VK.',
    6: 'VK ограничил частоту запросов. Подождите несколько секунд и попробуйте снова.',
    7: 'У ключа доступа недостаточно прав. Проверьте разрешения «Стена» (wall) и «Фотографии» (photos).',
    15: 'VK не дал доступ. Проверьте роль редактора или администратора паблика и разрешения wall и photos.',
    27: 'VK отклонил авторизацию сообщества. Для публикации с фото нужен пользовательский токен редактора или администратора с правами wall и photos. Замените ключ рядом с названием паблика.',
    28: 'Сервисный ключ приложения не подходит для публикации. Нужен пользовательский токен VK с правами wall и photos.',
    100: method === 'groups.getById'
      ? 'Проверьте ID, короткое имя или ссылку на сообщество.'
      : method === 'photos.saveWallPhoto'
        ? 'VK не сохранил фотографию. ' + photoParameterError(raw)
        : 'VK отклонил параметры запроса.',
    214: 'ВКонтакте запретил публикацию этой записи. Проверьте, нет ли ограничений на стене сообщества.',
    219: 'ВКонтакте отклонил публикацию: похожая рекламная запись уже недавно выходила.',
    220: 'Слишком много получателей у записи.',
    222: 'ВКонтакте запретил ссылки в этой записи.',
    224: 'Слишком много рекламных записей за последнее время.',
    13000: 'Публикация отклонена из-за активных ограничений (страйков) сообщества.',
  };
  const userFacingStatuses = new Set([5, 7, 15, 27, 28, 100, 214, 222, 224, 13000]);
  const message = friendly[code] ? `${friendly[code]} (VK ${code}, ${method})` : `ВКонтакте вернул ошибку ${code}: ${raw}`;
  // Для ошибок, зависящих от введённых данных, отдаём 400, чтобы интерфейс показал их как ошибку формы.
  const status = userFacingStatuses.has(code) ? 400 : code === 6 ? 429 : 502;
  return new AppError(status, 'VK_API_ERROR', message, details);
}

function photoParameterError(raw: string): string {
  // Не переносим в историю значения параметров загрузки и ключи.
  const field = raw.match(/\b(group_id|user_id|photo|server|hash|album_id|owner_id|access_token)\b/i)?.[1];
  return field ? 'VK отклонил параметр «' + field + '».'
    : 'В ответе VK не указан конкретный параметр.';
}

async function parseVkResponse<T>(response: Response, method: string): Promise<T> {
  let payload: { response?: T; error?: VkErrorPayload };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new AppError(502, 'VK_BAD_RESPONSE', `ВКонтакте вернул некорректный ответ (${method}).`);
  }
  if (payload.error) throw mapVkError(method, payload.error);
  if (!response.ok) {
    throw new AppError(502, 'VK_HTTP_ERROR', `ВКонтакте вернул HTTP ${response.status} (${method}).`);
  }
  if (payload.response === undefined) {
    throw new AppError(502, 'VK_BAD_RESPONSE', `В ответе ВКонтакте нет данных (${method}).`);
  }
  return payload.response;
}

export class VkClient {
  private readonly apiBase: string;
  private readonly apiVersion: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly token: string,
    options: { apiBase?: string; apiVersion?: string; fetchImpl?: typeof fetch } = {},
  ) {
    this.apiBase = (options.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
    this.apiVersion = options.apiVersion || DEFAULT_API_VERSION;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async call<T>(method: string, params: Record<string, string | number | undefined | null> = {}): Promise<T> {
    const body = new URLSearchParams();
    body.set('v', this.apiVersion);
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      body.set(key, String(value));
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBase}/${method}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new AppError(502, 'VK_UNAVAILABLE', `Не удалось связаться с VK API: ${errorMessage(error)}`);
    }
    return parseVkResponse<T>(response, method);
  }
}

/* ------------------------------------------------------------------ */
/* Проверка сообщества                                                 */
/* ------------------------------------------------------------------ */

interface VkGroupDto {
  deactivated?: string;
  admin_level?: number;
  is_admin?: number;
  id?: number | string;
  name?: string;
  screen_name?: string;
  photo_200?: string;
  photo_100?: string;
  photo_50?: string;
}

export async function listManagedGroups(token: string) {
  const client = new VkClient(token);
  const groups = new Map<number, { id: number; name: string; screenName: string; level: number | null }>();
  let offset = 0;
  while (true) {
    const page = await client.call<{ count: number; items: VkGroupDto[] }>('groups.get', {
      extended: 1, filter: 'editor', fields: 'admin_level,is_admin', count: 1000, offset,
    });
    if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.count)) {
      throw new AppError(502, 'VK_BAD_RESPONSE', 'Не удалось прочитать список сообществ VK.');
    }
    for (const group of page.items) {
      const id = Number(group.id);
      if (!Number.isSafeInteger(id) || id <= 0 || group.deactivated || group.is_admin === 0 ||
          (group.admin_level != null && group.admin_level < 2)) continue;
      groups.set(id, { id, name: group.name?.trim() || 'Паблик ' + id,
        screenName: group.screen_name || '', level: group.admin_level ?? null });
    }
    offset += page.items.length;
    if (!page.items.length || offset >= page.count) break;
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export interface VkCommunityInfo {
  id: number;
  name: string;
  screenName: string;
  avatarUrl: string | null;
}

export async function verifyVkCommunity(
  token: string,
  query: string,
  options: { apiBase?: string; apiVersion?: string; fetchImpl?: typeof fetch; checkPublishing?: boolean } = {},
): Promise<VkCommunityInfo> {
  const client = new VkClient(token, options);
  const response = await client.call<{ groups?: VkGroupDto[] } | VkGroupDto[]>('groups.getById', {
    group_id: query,
    fields: options.checkPublishing ? 'is_admin,admin_level' : undefined,
  });
  const groups = Array.isArray(response) ? response : Array.isArray(response?.groups) ? response.groups : [];
  const group = groups[0];
  const id = group ? Number(group.id) : Number.NaN;
  if (!group || !Number.isFinite(id) || id <= 0) {
    throw new AppError(404, 'VK_GROUP_NOT_FOUND', 'Сообщество не найдено. Проверьте ID, короткое имя или ссылку.');
  }
  if (options.checkPublishing) {
    // Чтение публичной карточки доступно и ключам, с которыми загрузка фото запрещена.
    await getWallUploadUrl(client, id);
    if (group.is_admin === 0 || (group.admin_level != null && group.admin_level < 2)) {
      throw new AppError(400, 'VK_ROLE_REQUIRED', 'Для публикации от имени паблика нужен токен его редактора или администратора.');
    }
  }
  const rawAvatar = group.photo_200 || group.photo_100 || group.photo_50 || null;
  const avatarUrl = rawAvatar && /^https?:\/\//i.test(rawAvatar) ? rawAvatar : null;
  return {
    id,
    name: (group.name || '').trim() || `Сообщество ${id}`,
    screenName: (group.screen_name || '').trim(),
    avatarUrl,
  };
}

/* ------------------------------------------------------------------ */
/* Публикация                                                          */
/* ------------------------------------------------------------------ */

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

interface WallUploadServer {
  upload_url?: string;
  album_id?: number;
  user_id?: number;
}

interface SavedWallPhoto {
  id?: number | string;
  owner_id?: number | string;
}

async function getWallUploadUrl(client: VkClient, groupId: number): Promise<string> {
  const uploadInfo = await client.call<WallUploadServer>('photos.getWallUploadServer', { group_id: groupId });
  if (!uploadInfo?.upload_url) {
    throw new AppError(502, 'VK_UPLOAD_FAILED', 'ВКонтакте не выдал адрес для загрузки фотографии.');
  }
  return uploadInfo.upload_url;
}

async function uploadWallPhoto(
  client: VkClient,
  groupId: number,
  filePath: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const buffer = await fs.promises.readFile(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
  try {
    return await sendWallPhoto(client, groupId, fetchImpl, buffer, mime, path.basename(filePath));
  } catch (error) {
    if (ext !== 'png' || !(error instanceof AppError)) throw error;
    const details = error.details as { vkCode?: number; method?: string; vkMessage?: string } | undefined;
    const rejectedPhoto = details?.method === 'photos.saveWallPhoto' && details.vkCode === 100 &&
      !/\b(group_id|user_id|owner_id|access_token|album_id)\b/i.test(details.vkMessage ?? '');
    if (!rejectedPhoto && error.code !== 'VK_EMPTY_PHOTO') throw error;
    // Повторяем только загрузку, с новым адресом VK. Оригинал на диске не меняем.
    let copy: Buffer;
    try {
      if (buffer.length < 24 || buffer.readUInt32BE(16) * buffer.readUInt32BE(20) > 16_000_000) throw error;
      const { width, height, data } = PNG.sync.read(buffer);
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        if (alpha === 1) continue;
        for (let c = i; c < i + 3; c++) data[c] = Math.round(data[c] * alpha + 255 * (1 - alpha));
      }
      copy = jpeg.encode({ data, width, height }, 95).data;
    } catch {
      throw error;
    }
    return sendWallPhoto(client, groupId, fetchImpl, copy, 'image/jpeg', 'photo.jpg');
  }
}

async function sendWallPhoto(
  client: VkClient, groupId: number, fetchImpl: typeof fetch, buffer: Buffer, mime: string, filename: string,
): Promise<string> {
  const uploadUrl = await getWallUploadUrl(client, groupId);
  const form = new FormData();
  form.append('photo', new Blob([new Uint8Array(buffer)], { type: mime }), filename);

  let response: Response;
  try {
    response = await fetchImpl(uploadUrl, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(90_000),
    });
  } catch (error) {
    throw new AppError(502, 'VK_UPLOAD_FAILED', `Не удалось загрузить фотографию во ВКонтакте: ${errorMessage(error)}`);
  }

  let upload: { server?: number | string; photo?: unknown; hash?: string; error?: unknown };
  try {
    upload = (await response.json()) as typeof upload;
  } catch {
    throw new AppError(502, 'VK_UPLOAD_FAILED', 'Сервер загрузки ВКонтакте вернул некорректный ответ.');
  }
  if (!response.ok || !upload || upload.error || upload.photo === undefined || upload.server == null || !upload.hash) {
    throw new AppError(502, 'VK_UPLOAD_FAILED', 'ВКонтакте не принял фотографию. Попробуйте заменить изображение или повторить позже.');
  }
  const payload = typeof upload.photo === 'string' ? upload.photo : JSON.stringify(upload.photo);
  if (!payload || /^\s*(?:\[\s*\]|\{\s*\}|null)?\s*$/.test(payload)) {
    throw new AppError(502, 'VK_EMPTY_PHOTO', 'Сервер загрузки VK вернул пустой список фотографий. Попробуйте другое изображение.');
  }

  const saved = await client.call<SavedWallPhoto[] | SavedWallPhoto>('photos.saveWallPhoto', {
    group_id: groupId,
    server: String(upload.server),
    photo: payload,
    hash: String(upload.hash),
  });
  const photo = Array.isArray(saved) ? saved[0] : saved;
  const id = photo ? Number(photo.id) : Number.NaN;
  const ownerId = photo ? Number(photo.owner_id) : Number.NaN;
  if (!Number.isFinite(id) || !Number.isFinite(ownerId)) {
    throw new AppError(502, 'VK_UPLOAD_FAILED', 'ВКонтакте не вернул идентификатор сохранённой фотографии.');
  }
  return `photo${ownerId}_${id}`;
}

export interface PublishToVkInput {
  token: string;
  groupId: number;
  ownerId: number;
  message: string;
  imagePaths?: string[];
  guid?: string;
  apiBase?: string;
  apiVersion?: string;
  fetchImpl?: typeof fetch;
}

export interface PublishToVkResult {
  postId: number;
  attachments: string[];
}

export async function publishToVk(input: PublishToVkInput): Promise<PublishToVkResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const client = new VkClient(input.token, {
    apiBase: input.apiBase,
    apiVersion: input.apiVersion,
    fetchImpl,
  });

  const imagePaths = input.imagePaths ?? [];
  if (imagePaths.length > 10) {
    throw new AppError(400, 'VK_TOO_MANY_IMAGES', 'ВКонтакте принимает не более 10 изображений в одной записи.');
  }
  if (!input.message.trim() && imagePaths.length === 0) {
    throw new AppError(400, 'EMPTY_POST', 'Добавьте текст или изображение перед публикацией.');
  }

  const attachments: string[] = [];
  for (const imagePath of imagePaths) {
    if (!fs.existsSync(imagePath)) {
      throw new AppError(400, 'IMAGE_FILE_MISSING', 'Файл изображения не найден на диске. Сгенерируйте изображение заново.');
    }
    attachments.push(await uploadWallPhoto(client, Math.abs(input.groupId), imagePath, fetchImpl));
  }

  const params: Record<string, string | number | undefined> = {
    owner_id: input.ownerId < 0 ? input.ownerId : -Math.abs(input.groupId),
    from_group: 1,
    guid: input.guid,
  };
  if (input.message.trim()) params.message = input.message;
  if (attachments.length > 0) params.attachments = attachments.join(',');

  const posted = await client.call<{ post_id?: number | string }>('wall.post', params);
  const postId = Number(posted?.post_id);
  if (!Number.isFinite(postId) || postId <= 0) {
    throw new AppError(502, 'VK_BAD_RESPONSE', 'ВКонтакте не вернул идентификатор опубликованной записи.');
  }
  return { postId, attachments };
}
