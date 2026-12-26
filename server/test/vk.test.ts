import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { VkClient, publishToVk, verifyVkCommunity } from '../src/services/vk.js';

const API = 'https://vk.test/method';
const UPLOAD_URL = 'https://upload.vk.test/upload.jpg';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-vk-test-'));
afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

let fileCounter = 0;
function tempImage(name: string, bytes: Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])): string {
  fileCounter += 1;
  const dir = path.join(tempDir, `case-${fileCounter}`);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

interface Call {
  url: string;
  init?: RequestInit;
}

type FetchHandler = (call: Call) => Response | Promise<Response> | undefined;

function makeFetch(handler: FetchHandler) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call = { url, init };
    calls.push(call);
    const result = await handler(call);
    if (result instanceof Response) return result;
    throw new Error(`Неожиданный запрос: ${init?.method ?? 'GET'} ${url}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function formParams(call: Call): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(String(call.init?.body ?? '')));
}

async function expectAsyncError(promise: Promise<unknown>, code: string, status?: number): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    if (status !== undefined) expect(appError.status).toBe(status);
    return appError;
  }
  throw new Error(`Ожидалась ошибка ${code}, но промис успешно завершился`);
}

/* ------------------------------------------------------------------ */
/* VkClient.call                                                       */
/* ------------------------------------------------------------------ */

describe('VkClient.call', () => {
  it('отправляет POST с Bearer-токеном и form-urlencoded параметрами', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ response: { groups: [] } }));
    const client = new VkClient('secret-token', {
      apiBase: `${API}/`,
      apiVersion: '5.131',
      fetchImpl,
    });

    const result = await client.call<{ groups: unknown[] }>('groups.getById', {
      group_id: 'club1',
      count: 3,
      flag: '',
      skipUndefined: undefined,
      skipNull: null,
    });

    expect(result).toEqual({ groups: [] });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.url).toBe(`${API}/groups.getById`);
    expect(call.init?.method).toBe('POST');
    expect(call.init?.headers).toEqual({
      Authorization: 'Bearer secret-token',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    expect(formParams(call)).toEqual({
      v: '5.131',
      group_id: 'club1',
      count: '3',
      flag: '',
    });
  });

  it('возвращает falsy-значения response (например, 0), если поле присутствует', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({ response: 0 }));
    const client = new VkClient('t', { apiBase: API, fetchImpl });
    expect(await client.call<number>('some.method')).toBe(0);
  });

  it('отправляет пустой набор параметров (только v)', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse({ response: true }));
    const client = new VkClient('t', { apiBase: API, apiVersion: '5.199', fetchImpl });
    await client.call('some.method');
    expect(calls[0].init?.body).toBe('v=5.199');
  });

  it.each([
    [5, 400, 'отклонил ключ'],
    [6, 429, 'ограничил частоту'],
    [7, 400, 'недостаточно прав'],
    [15, 400, 'не дал доступ'],
    [27, 400, 'пользовательский токен'],
    [28, 400, 'Сервисный ключ'],
    [100, 400, 'отклонил параметры'],
    [214, 400, 'запретил публикацию'],
    [222, 400, 'запретил ссылки'],
    [224, 400, 'Слишком много рекламных записей'],
    [13000, 400, 'ограничений (страйков)'],
    [219, 502, 'похожая рекламная запись'],
    [220, 502, 'Слишком много получателей'],
    [1, 502, 'ВКонтакте вернул ошибку 1: raw'],
    [999, 502, 'ВКонтакте вернул ошибку 999: странная ошибка'],
  ])('преобразует ошибку VK %i в HTTP %i', async (vkCode, status, messagePart) => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse({ error: { error_code: vkCode, error_msg: vkCode === 999 ? 'странная ошибка' : 'raw' } }),
    );
    const client = new VkClient('t', { apiBase: API, fetchImpl });

    const error = await expectAsyncError(client.call('wall.post'), 'VK_API_ERROR', status);
    expect(error.message).toContain(messagePart);
    expect(error.details).toEqual({
      vkCode,
      vkMessage: vkCode === 999 ? 'странная ошибка' : 'raw',
      method: 'wall.post',
    });
  });

  it('использует сообщение по умолчанию, если error_msg отсутствует', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse({ error: { error_code: 999 } }));
    const client = new VkClient('t', { apiBase: API, fetchImpl });
    const error = await expectAsyncError(client.call('wall.post'), 'VK_API_ERROR', 502);
    expect(error.message).toContain('неизвестная ошибка');
  });

  it('обрабатывает некорректный JSON и отсутствие данных в ответе', async () => {
    const badJson = makeFetch(() => new Response('<html>error</html>', { status: 200 }));
    await expectAsyncError(
      new VkClient('t', { apiBase: API, fetchImpl: badJson.fetchImpl }).call('groups.getById'),
      'VK_BAD_RESPONSE',
      502,
    );

    const empty = makeFetch(() => jsonResponse({}));
    const emptyError = await expectAsyncError(
      new VkClient('t', { apiBase: API, fetchImpl: empty.fetchImpl }).call('groups.getById'),
      'VK_BAD_RESPONSE',
      502,
    );
    expect(emptyError.message).toContain('нет данных (groups.getById)');
  });

  it('различает HTTP-ошибку без тела ошибки VK и ошибку VK в теле', async () => {
    const httpError = makeFetch(() => jsonResponse({}, 500));
    const first = await expectAsyncError(
      new VkClient('t', { apiBase: API, fetchImpl: httpError.fetchImpl }).call('wall.post'),
      'VK_HTTP_ERROR',
      502,
    );
    expect(first.message).toContain('HTTP 500 (wall.post)');

    const vkError = makeFetch(() => jsonResponse({ error: { error_code: 10, error_msg: 'Internal error' } }, 500));
    const second = await expectAsyncError(
      new VkClient('t', { apiBase: API, fetchImpl: vkError.fetchImpl }).call('wall.post'),
      'VK_API_ERROR',
      502,
    );
    expect(second.message).toContain('Internal error');
  });

  it('сообщает о сетевой недоступности VK API', async () => {
    const { fetchImpl } = makeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const error = await expectAsyncError(
      new VkClient('t', { apiBase: API, fetchImpl }).call('wall.post'),
      'VK_UNAVAILABLE',
      502,
    );
    expect(error.message).toContain('Не удалось связаться с VK API');
    expect(error.message).toContain('fetch failed');
  });
});

/* ------------------------------------------------------------------ */
/* verifyVkCommunity                                                   */
/* ------------------------------------------------------------------ */

describe('verifyVkCommunity', () => {
  it('возвращает данные сообщества из нового формата ответа groups.getById', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse({
        response: {
          groups: [
            {
              id: 123,
              name: '  Мой клуб  ',
              screen_name: ' myclub ',
              photo_200: 'https://sun9.example/avatar.jpg',
              photo_100: 'https://sun9.example/avatar100.jpg',
            },
          ],
        },
      }),
    );

    const result = await verifyVkCommunity('vk-token', 'myclub', {
      apiBase: API,
      apiVersion: '5.131',
      fetchImpl,
    });

    expect(result).toEqual({
      id: 123,
      name: 'Мой клуб',
      screenName: 'myclub',
      avatarUrl: 'https://sun9.example/avatar.jpg',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${API}/groups.getById`);
    expect(calls[0].init?.headers).toMatchObject({ Authorization: 'Bearer vk-token' });
    expect(formParams(calls[0])).toEqual({ v: '5.131', group_id: 'myclub' });
  });

  it('поддерживает старый формат-массив, строковый id и запасные аватары', async () => {
    const legacy = makeFetch(() =>
      jsonResponse({
        response: [{ id: '456', name: '  ', screen_name: '', photo_200: null, photo_100: 'https://cdn.example/100.jpg' }],
      }),
    );
    expect(
      await verifyVkCommunity('t', '456', { apiBase: API, fetchImpl: legacy.fetchImpl }),
    ).toEqual({
      id: 456,
      name: 'Сообщество 456',
      screenName: '',
      avatarUrl: 'https://cdn.example/100.jpg',
    });

    const fallback = makeFetch(() =>
      jsonResponse({
        response: {
          groups: [{ id: 789, name: 'Клуб', screen_name: 'club789', photo_50: '//cdn.example/50.jpg' }],
        },
      }),
    );
    // Протокол-относительный адрес не считается абсолютным http(s)-URL.
    expect(await verifyVkCommunity('t', 'club789', { apiBase: API, fetchImpl: fallback.fetchImpl })).toEqual({
      id: 789,
      name: 'Клуб',
      screenName: 'club789',
      avatarUrl: null,
    });

    const photo50 = makeFetch(() =>
      jsonResponse({
        response: {
          groups: [{ id: 790, name: 'Клуб', screen_name: 'club790', photo_50: 'https://cdn.example/50.jpg' }],
        },
      }),
    );
    expect((await verifyVkCommunity('t', 'club790', { apiBase: API, fetchImpl: photo50.fetchImpl })).avatarUrl).toBe(
      'https://cdn.example/50.jpg',
    );
  });

  it('сообщает, если сообщество не найдено или id некорректен', async () => {
    for (const response of [{ groups: [] }, [], { groups: [{}] }, { groups: [{ id: 0, name: 'X' }] }, { groups: [{ id: 'abc' }] }]) {
      const { fetchImpl } = makeFetch(() => jsonResponse({ response }));
      const error = await expectAsyncError(
        verifyVkCommunity('t', 'missing', { apiBase: API, fetchImpl }),
        'VK_GROUP_NOT_FOUND',
        404,
      );
      expect(error.message).toContain('Сообщество не найдено');
    }
  });

  it('пробрасывает ошибку VK API (например, неверный ключ)', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse({ error: { error_code: 5, error_msg: 'User authorization failed' } }),
    );
    const error = await expectAsyncError(
      verifyVkCommunity('bad-token', 'myclub', { apiBase: API, fetchImpl }),
      'VK_API_ERROR',
      400,
    );
    expect(error.message).toContain('отклонил ключ');
  });
});

/* ------------------------------------------------------------------ */
/* publishToVk                                                         */
/* ------------------------------------------------------------------ */

interface StandardHandlerOptions {
  uploadInfo?: unknown;
  uploadResponse?: () => Response;
  saveResponse?: (index: number, params: Record<string, string>) => Response;
  postResponse?: () => Response;
}

/** Имитирует полный цикл VK API для публикации: upload server → upload → save → wall.post. */
function makeVkPublishFetch(options: StandardHandlerOptions = {}) {
  const uploads: FormData[] = [];
  let saveCount = 0;
  let postCount = 0;
  const { fetchImpl, calls } = makeFetch(({ url, init }) => {
    if (url === `${API}/photos.getWallUploadServer`) {
      return jsonResponse({
        response: options.uploadInfo ?? { upload_url: UPLOAD_URL, album_id: 1, user_id: 777 },
      });
    }
    if (url === UPLOAD_URL) {
      const form = init?.body;
      if (!(form instanceof FormData)) throw new Error('Ожидалась FormData при загрузке фото');
      uploads.push(form);
      const index = uploads.length;
      if (options.uploadResponse) return options.uploadResponse();
      return jsonResponse({ server: 123, photo: '[{"photo":"ok"}]', hash: `hash-${index}` });
    }
    if (url === `${API}/photos.saveWallPhoto`) {
      saveCount += 1;
      const params = formParams({ url, init });
      if (options.saveResponse) return options.saveResponse(saveCount, params);
      return jsonResponse({ response: [{ id: 499 + saveCount, owner_id: -777 }] });
    }
    if (url === `${API}/wall.post`) {
      postCount += 1;
      if (options.postResponse) return options.postResponse();
      return jsonResponse({ response: { post_id: 41 + postCount } });
    }
    return undefined;
  });
  return { fetchImpl, calls, uploads };
}

describe('publishToVk', () => {
  it('проходит полный цикл: upload server → загрузка фото → saveWallPhoto → wall.post', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const file = tempImage('post.png', bytes);
    const { fetchImpl, calls, uploads } = makeVkPublishFetch();

    const result = await publishToVk({
      token: 'vk-token',
      groupId: 777,
      ownerId: -777,
      message: '  Привет, мир!  ',
      imagePaths: [file],
      guid: 'guid-42',
      apiBase: API,
      fetchImpl,
    });

    expect(result).toEqual({ postId: 42, attachments: ['photo-777_500'] });
    expect(calls.map((call) => call.url)).toEqual([
      `${API}/photos.getWallUploadServer`,
      UPLOAD_URL,
      `${API}/photos.saveWallPhoto`,
      `${API}/wall.post`,
    ]);

    const [uploadServerCall, uploadCall, saveCall, postCall] = calls;

    // 1. Получение адреса загрузки.
    expect(uploadServerCall.init?.method).toBe('POST');
    expect(uploadServerCall.init?.headers).toEqual({
      Authorization: 'Bearer vk-token',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    expect(formParams(uploadServerCall)).toEqual({ v: '5.199', group_id: '777' });

    // 2. Загрузка файла на upload_url: multipart FormData с полем photo.
    expect(uploadCall.init?.method).toBe('POST');
    expect(uploadCall.init?.headers).toBeUndefined();
    expect(uploads).toHaveLength(1);
    const photo = uploads[0].get('photo');
    expect(photo).toBeInstanceOf(Blob);
    expect((photo as File).name).toBe('post.png');
    expect((photo as File).type).toBe('image/png');
    const uploadedBytes = Buffer.from(await (photo as Blob).arrayBuffer());
    expect(uploadedBytes.equals(bytes)).toBe(true);

    // 3. Сохранение фото на стене.
    expect(formParams(saveCall)).toEqual({
      v: '5.199',
      group_id: '777',
      server: '123',
      photo: '[{"photo":"ok"}]',
      hash: 'hash-1',
    });
    expect(saveCall.init?.headers).toEqual({
      Authorization: 'Bearer vk-token',
      'Content-Type': 'application/x-www-form-urlencoded',
    });

    // 4. Публикация записи с вложением.
    expect(formParams(postCall)).toEqual({
      v: '5.199',
      owner_id: '-777',
      from_group: '1',
      guid: 'guid-42',
      // Текст записи отправляется как есть, без обрезки пробелов (trim используется только для проверки на пустоту).
      message: '  Привет, мир!  ',
      attachments: 'photo-777_500',
    });
  });

  it('загружает несколько изображений и перечисляет вложения через запятую', async () => {
    const first = tempImage('first.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    const second = tempImage('second.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 2]));
    const { fetchImpl, calls, uploads } = makeVkPublishFetch();

    const result = await publishToVk({
      token: 'vk-token',
      groupId: -777,
      ownerId: 5, // положительный ownerId нормализуется к -|groupId|
      message: 'Два изображения',
      imagePaths: [first, second],
      apiBase: API,
      fetchImpl,
    });

    expect(result).toEqual({ postId: 42, attachments: ['photo-777_500', 'photo-777_501'] });
    expect(uploads).toHaveLength(2);
    expect((uploads[0].get('photo') as File).name).toBe('first.png');
    expect((uploads[0].get('photo') as File).type).toBe('image/png');
    expect((uploads[1].get('photo') as File).name).toBe('second.jpg');
    expect((uploads[1].get('photo') as File).type).toBe('image/jpeg');

    // group_id для методов альбома — всегда положительный.
    const uploadServerCalls = calls.filter((call) => call.url === `${API}/photos.getWallUploadServer`);
    expect(uploadServerCalls).toHaveLength(2);
    for (const call of uploadServerCalls) expect(formParams(call).group_id).toBe('777');

    const saveCalls = calls.filter((call) => call.url === `${API}/photos.saveWallPhoto`);
    expect(saveCalls.map(formParams)).toEqual([
      { v: '5.199', group_id: '777', server: '123', photo: '[{"photo":"ok"}]', hash: 'hash-1' },
      { v: '5.199', group_id: '777', server: '123', photo: '[{"photo":"ok"}]', hash: 'hash-2' },
    ]);

    const postCall = calls[calls.length - 1];
    expect(postCall.url).toBe(`${API}/wall.post`);
    const postParams = formParams(postCall);
    expect(postParams.attachments).toBe('photo-777_500,photo-777_501');
    expect(postParams.owner_id).toBe('-777');
    expect(postParams.from_group).toBe('1');
    expect(postParams.message).toBe('Два изображения');
    expect('guid' in postParams).toBe(false);
  });

  it('публикует запись только с изображением без параметра message', async () => {
    const file = tempImage('only-image.png');
    const { fetchImpl, calls } = makeVkPublishFetch();

    const result = await publishToVk({
      token: 'vk-token',
      groupId: 777,
      ownerId: -777,
      message: '   ',
      imagePaths: [file],
      apiBase: `${API}/`,
      fetchImpl,
    });

    expect(result).toEqual({ postId: 42, attachments: ['photo-777_500'] });
    const postCall = calls[calls.length - 1];
    expect(postCall.url).toBe(`${API}/wall.post`);
    const params = formParams(postCall);
    expect('message' in params).toBe(false);
    expect(params.attachments).toBe('photo-777_500');
  });

  it('публикует запись только с текстом, не обращаясь к загрузке фотографий', async () => {
    const { fetchImpl, calls } = makeVkPublishFetch();

    const result = await publishToVk({
      token: 'vk-token',
      groupId: 777,
      ownerId: -777,
      message: 'Только текст',
      imagePaths: [],
      apiBase: `${API}/`,
      fetchImpl,
    });

    expect(result).toEqual({ postId: 42, attachments: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${API}/wall.post`);
    expect(formParams(calls[0])).toEqual({
      v: '5.199',
      owner_id: '-777',
      from_group: '1',
      message: 'Только текст',
    });
  });

  it('не принимает больше 10 изображений и пустую запись', async () => {
    const { fetchImpl, calls } = makeVkPublishFetch();
    const elevenPaths = Array.from({ length: 11 }, (_, index) => path.join(tempDir, `missing-${index}.png`));

    await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: elevenPaths,
        apiBase: API,
        fetchImpl,
      }),
      'VK_TOO_MANY_IMAGES',
      400,
    );
    await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: '   ',
        imagePaths: [],
        apiBase: API,
        fetchImpl,
      }),
      'EMPTY_POST',
      400,
    );
    await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: '',
        apiBase: API,
        fetchImpl,
      }),
      'EMPTY_POST',
      400,
    );
    expect(calls).toHaveLength(0);
  });

  it('сообщает об отсутствующем файле изображения до обращения к VK', async () => {
    const { fetchImpl, calls } = makeVkPublishFetch();
    const error = await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [path.join(tempDir, 'does-not-exist.png')],
        apiBase: API,
        fetchImpl,
      }),
      'IMAGE_FILE_MISSING',
      400,
    );
    expect(error.message).toContain('не найден на диске');
    expect(calls).toHaveLength(0);
  });

  it('проверяет существование файлов последовательно и не публикует запись при ошибке на втором файле', async () => {
    const file = tempImage('first-ok.png');
    const { fetchImpl, calls } = makeVkPublishFetch();
    await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file, path.join(tempDir, 'missing-second.png')],
        apiBase: API,
        fetchImpl,
      }),
      'IMAGE_FILE_MISSING',
      400,
    );
    // Первый файл успевает загрузиться, но wall.post не вызывается.
    expect(calls.some((call) => call.url === `${API}/wall.post`)).toBe(false);
    expect(calls.some((call) => call.url === `${API}/photos.getWallUploadServer`)).toBe(true);
  });

  it.each(['empty', 'error100'])('повторяет загрузку в JPEG после %s и создаёт одну запись', async failure => {
    const bytes = PNG.sync.write(new PNG({ width: 8, height: 8, fill: true }));
    const file = tempImage('source.png', bytes);
    let attempts = 0;
    const { fetchImpl, calls, uploads } = makeVkPublishFetch({
      uploadResponse: () => jsonResponse({
        server: ++attempts, hash: 'h', photo: attempts === 1 && failure === 'empty' ? '[]' : [{ photo: 'ok' }],
      }),
      saveResponse: (_, params) => {
        expect(params.photo).toBe('[{"photo":"ok"}]');
        return attempts === 1
          ? jsonResponse({ error: { error_code: 100, error_msg: 'photo is invalid' } })
          : jsonResponse({ response: [{ id: 8, owner_id: -777 }] });
      },
    });
    await publishToVk({ token: 't', groupId: 777, ownerId: -777, message: 'Тест', imagePaths: [file], apiBase: API, fetchImpl });
    expect(uploads).toHaveLength(2);
    expect((uploads[1].get('photo') as File).type).toBe('image/jpeg');
    expect(calls.filter(c => c.url.endsWith('/photos.saveWallPhoto'))).toHaveLength(failure === 'empty' ? 1 : 2);
    expect(calls.filter(c => c.url.endsWith('/wall.post'))).toHaveLength(1);
    expect(fs.readFileSync(file)).toEqual(bytes);
  });

  it('не повторяет загрузку при неверном group_id и сохраняет контекст ошибки VK', async () => {
    const file = tempImage('source.png', PNG.sync.write(new PNG({ width: 8, height: 8, fill: true })));
    const { fetchImpl, calls, uploads } = makeVkPublishFetch({
      saveResponse: () => jsonResponse({ error: { error_code: 100, error_msg: 'invalid group_id' } }),
    });
    const error = await expectAsyncError(publishToVk({
      token: 't', groupId: 777, ownerId: -777, message: 'Тест', imagePaths: [file], apiBase: API, fetchImpl,
    }), 'VK_API_ERROR', 400);
    expect(error.message).toContain('group_id');
    expect(error.message).toContain('VK 100, photos.saveWallPhoto');
    expect(uploads).toHaveLength(1);
    expect(calls.some(c => c.url.endsWith('/wall.post'))).toBe(false);
  });

  it('возвращает VK_UPLOAD_FAILED, если VK не выдал upload_url', async () => {
    const file = tempImage('no-upload-url.png');
    const { fetchImpl, calls } = makeVkPublishFetch({ uploadInfo: { album_id: 1 } });
    const error = await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file],
        apiBase: API,
        fetchImpl,
      }),
      'VK_UPLOAD_FAILED',
      502,
    );
    expect(error.message).toContain('не выдал адрес');
    expect(calls).toHaveLength(1);
  });

  it('возвращает VK_UPLOAD_FAILED, если сервер загрузки вернул error, HTTP-ошибку или неполные данные', async () => {
    const cases: Array<() => Response> = [
      () => jsonResponse({ error: { message: 'bad photo' } }),
      () => jsonResponse({ server: 123, hash: 'h' }),
      () => jsonResponse({ photo: '[]', hash: 'h' }),
      () => jsonResponse({ server: 123, photo: '[]' }),
      () => jsonResponse({ server: 1, photo: '[]', hash: 'h' }, 500),
    ];
    for (const uploadResponse of cases) {
      const file = tempImage('upload-fail.png');
      const { fetchImpl, calls } = makeVkPublishFetch({ uploadResponse });
      const error = await expectAsyncError(
        publishToVk({
          token: 't',
          groupId: 777,
          ownerId: -777,
          message: 'Текст',
          imagePaths: [file],
          apiBase: API,
          fetchImpl,
        }),
        'VK_UPLOAD_FAILED',
        502,
      );
      expect(error.message).toContain('не принял фотографию');
      expect(calls.some((call) => call.url === `${API}/wall.post`)).toBe(false);
    }
  });

  it('возвращает VK_UPLOAD_FAILED, если сервер загрузки вернул не JSON', async () => {
    const file = tempImage('upload-html.png');
    const { fetchImpl, calls } = makeVkPublishFetch({
      uploadResponse: () => new Response('<html>oops</html>', { status: 500 }),
    });
    const error = await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file],
        apiBase: API,
        fetchImpl,
      }),
      'VK_UPLOAD_FAILED',
      502,
    );
    expect(error.message).toContain('некорректный ответ');
    expect(calls.some((call) => call.url === `${API}/wall.post`)).toBe(false);
  });

  it('возвращает VK_UPLOAD_FAILED при сетевой ошибке загрузки фото', async () => {
    const file = tempImage('upload-network-fail.png');
    const { fetchImpl, calls } = makeFetch(({ url }) => {
      if (url === `${API}/photos.getWallUploadServer`) {
        return jsonResponse({ response: { upload_url: UPLOAD_URL } });
      }
      if (url === UPLOAD_URL) throw new TypeError('socket hang up');
      return undefined;
    });

    const error = await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file],
        apiBase: API,
        fetchImpl,
      }),
      'VK_UPLOAD_FAILED',
      502,
    );
    expect(error.message).toContain('Не удалось загрузить фотографию');
    expect(error.message).toContain('socket hang up');
    expect(calls.some((call) => call.url === `${API}/wall.post`)).toBe(false);
  });

  it('возвращает VK_UPLOAD_FAILED, если saveWallPhoto не вернул идентификатор фото', async () => {
    for (const body of [{ response: [] }, { response: [{}] }, { response: [{ id: 'abc', owner_id: -777 }] }]) {
      const file = tempImage('save-fail.png');
      const { fetchImpl, calls } = makeVkPublishFetch({ saveResponse: () => jsonResponse(body) });
      await expectAsyncError(
        publishToVk({
          token: 't',
          groupId: 777,
          ownerId: -777,
          message: 'Текст',
          imagePaths: [file],
          apiBase: API,
          fetchImpl,
        }),
        'VK_UPLOAD_FAILED',
        502,
      );
      expect(calls.some((call) => call.url === `${API}/wall.post`)).toBe(false);
    }
  });

  it('возвращает VK_BAD_RESPONSE, если wall.post не вернул положительный post_id', async () => {
    for (const body of [{ response: {} }, { response: { post_id: 0 } }, { response: { post_id: 'abc' } }]) {
      const file = tempImage('post-fail.png');
      const { fetchImpl } = makeVkPublishFetch({ postResponse: () => jsonResponse(body) });
      const error = await expectAsyncError(
        publishToVk({
          token: 't',
          groupId: 777,
          ownerId: -777,
          message: 'Текст',
          imagePaths: [file],
          apiBase: API,
          fetchImpl,
        }),
        'VK_BAD_RESPONSE',
        502,
      );
      expect(error.message).toContain('не вернул идентификатор опубликованной записи');
    }
  });

  it('пробрасывает ошибку VK API с wall.post (например, запрет публикации)', async () => {
    const file = tempImage('wall-error.png');
    const { fetchImpl, calls } = makeVkPublishFetch({
      postResponse: () => jsonResponse({ error: { error_code: 214, error_msg: 'Access denied' } }),
    });
    const error = await expectAsyncError(
      publishToVk({
        token: 't',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file],
        apiBase: API,
        fetchImpl,
      }),
      'VK_API_ERROR',
      400,
    );
    expect(error.message).toContain('запретил публикацию');
    expect(error.details).toMatchObject({ vkCode: 214, method: 'wall.post' });
    expect(calls[calls.length - 1].url).toBe(`${API}/wall.post`);
  });

  it('пробрасывает ошибку VK API при сохранении фото', async () => {
    const file = tempImage('save-vk-error.png');
    const { fetchImpl } = makeVkPublishFetch({
      saveResponse: () => jsonResponse({ error: { error_code: 5, error_msg: 'User authorization failed' } }),
    });
    const error = await expectAsyncError(
      publishToVk({
        token: 'bad-token',
        groupId: 777,
        ownerId: -777,
        message: 'Текст',
        imagePaths: [file],
        apiBase: API,
        fetchImpl,
      }),
      'VK_API_ERROR',
      400,
    );
    expect(error.message).toContain('отклонил ключ');
  });

  it('отправляет multipart с application/octet-stream для файлов с неизвестным расширением', async () => {
    const file = tempImage('picture.bin');
    const { fetchImpl, uploads } = makeVkPublishFetch();
    await publishToVk({
      token: 't',
      groupId: 777,
      ownerId: -777,
      message: 'Текст',
      imagePaths: [file],
      apiBase: API,
      fetchImpl,
    });
    expect((uploads[0].get('photo') as File).type).toBe('application/octet-stream');
  });
});
