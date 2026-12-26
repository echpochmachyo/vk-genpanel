import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { db, initSchema } from '../src/db.js';
import { decryptSecret } from '../src/lib/crypto.js';
import { createCommunity, getRawCommunity, updateCommunity } from '../src/store.js';

vi.mock('../src/config.js', async (original) => ({
  ...await original<typeof import('../src/config.js')>(),
  DB_PATH: ':memory:',
  ensureDataDirs: () => {},
  getAppSecret: () => 'test-secret',
}));

beforeEach(() => {
  initSchema();
  db.exec('DELETE FROM communities');
});
afterAll(() => db.close());

it('обновляет общий ключ один раз, проверяет роли и не раскрывает данные обновления', async () => {
  for (const id of [1, 2, 3, 4]) {
    createCommunity({
      id: String(id), name: 'Паблик ' + id, screenName: '', vkGroupId: id, ownerId: -id,
      avatarUrl: null, color: '#fff', isDemo: id === 3, tokenEncrypted: id === 4 ? '' : 'old',
      tokenHint: id === 4 ? null : '••••old', defaultWorkflowId: null,
    });
  }
  const { startVkId } = await import('../src/services/vkId.js');
  const { renewCommunities } = await import('../src/services/vkRenewal.js');
  const { ticket, state } = startVkId();
  let issued = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = new URLSearchParams(String(init.body));
    if (url.endsWith('oauth2/auth')) {
      if (issued) {
        expect(body.get('refresh_token')).toBe('secret-refresh-' + issued);
        expect(body.get('device_id')).toBe('private-device');
      }
      issued++;
      return Response.json({ state: body.get('state'), expires_in: 3600,
        access_token: 'access-secret-' + issued, refresh_token: 'secret-refresh-' + issued });
    }
    if (url.endsWith('/groups.get')) return Response.json({ response: { count: 2, items: [{ id: 1 }, { id: 2 }] } });
    const id = Number(body.get('group_id'));
    if (url.endsWith('/groups.getById')) return Response.json({
      response: { groups: [{ id, admin_level: issued === 2 && id === 2 ? 1 : 3 }] },
    });
    return Response.json({ response: { upload_url: 'https://test.invalid/' } });
  });
  try {
    const before = Date.now();
    const first = await renewCommunities({ ticket, state, code: 'example', deviceId: 'private-device' });
    expect(first.results.map(r => r.ok)).toEqual([true, true]);
    expect(first.communities.find(c => c.id === '1')?.vkExpiresAt).toBeGreaterThanOrEqual(before + 3600000);
    expect(JSON.stringify(first)).not.toMatch(/access-secret|secret-refresh|private-device|enc:v1/);
    expect(db.prepare('SELECT vk_refresh FROM communities WHERE id = ?').get('1')?.vk_refresh).toMatch(/^enc:v1:/);
    const second = await renewCommunities();
    expect(issued).toBe(2);
    expect(second.results.find(r => r.id === '2')?.ok).toBe(false);
    expect(decryptSecret(getRawCommunity('2')!.tokenEncrypted, 'test-secret')).toBe('access-secret-1');
    expect(decryptSecret(getRawCommunity('1')!.tokenEncrypted, 'test-secret')).toBe('access-secret-2');
    expect((await renewCommunities()).results.map(r => r.ok)).toEqual([true, true]);
    expect(issued).toBe(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('после входа загружает все страницы VK, разрешает только доступный паблик и завершает выбор', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const post = (path: string, data: object) => client('http://127.0.0.1:' + address.port + '/api/communities' + path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  try {
    const session = await (await post('/vk-id/start', {})).json();
    const offsets: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('oauth2/auth')) return Response.json({ state: session.state, access_token: 'private-test-key' });
      const body = new URLSearchParams(String(init.body));
      if (url.endsWith('/groups.get')) {
        expect(body.get('filter')).toBe('editor');
        expect(body.get('extended')).toBe('1');
        offsets.push(body.get('offset')!);
        const items = offsets.length === 1
          ? [{ id: 11, name: 'Б', admin_level: 2 }, { id: 12, admin_level: 1 }]
          : [{ id: 13, name: 'А', admin_level: 3 }, { id: 14, deactivated: 'deleted' }];
        return Response.json({ response: { count: 4, items } });
      }
      if (url.endsWith('/groups.getById')) return Response.json({ response: { groups: [{ id: 11, admin_level: 2 }] } });
      if (url.endsWith('/photos.getWallUploadServer')) return Response.json({ response: { upload_url: 'https://test.invalid/' } });
      throw new Error('Неожиданный вызов');
    });
    const response = await post('/vk-id/groups', { ...session, code: 'code', deviceId: 'device' });
    const result = await response.json();
    expect(JSON.stringify(result)).not.toContain('private-test-key');
    expect(offsets).toEqual(['0', '2']);
    expect(result.groups.map((g: { id: number }) => g.id)).toEqual([13, 11]);
    const token = { selection: result.selection };
    expect((await post('', { query: '12', token })).status).toBe(403);
    const saved = await post('', { query: '11', token });
    expect((await saved.json()).community.vkGroupId).toBe(11);
    expect((await post('', { query: '13', token })).status).toBe(400);
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('обменивает код VK ID один раз и хранит проверенный ключ только в зашифрованном виде', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const base = 'http://127.0.0.1:' + address.port + '/api/communities';
  const start = async () => (await client(base + '/vk-id/start', { method: 'POST' })).json();
  const save = (session: object) => client(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'example_club', token: { ...session, code: 'example', deviceId: 'device' } }),
  });
  try {
    const session = await start();
    const params = new URL(session.url).searchParams;
    const vk = vi.fn(async (url: string, init: RequestInit) => {
      if (url === 'https://id.vk.com/oauth2/auth') {
        const body = init.body as URLSearchParams;
        expect(body.get('redirect_uri')).toBe(params.get('redirect_uri'));
        expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'));
        return Response.json({ state: session.state, access_token: 'test-vkid-1234' });
      }
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-vkid-1234');
      return Response.json({ response: url.endsWith('/groups.getById')
        ? { groups: [{ id: 77, screen_name: 'example_club', admin_level: 3 }] }
        : { upload_url: 'https://upload.example/photo' } });
    });
    vi.stubGlobal('fetch', vk);
    expect((await save({ ...await start(), state: session.state })).status).toBe(400);
    expect(vk).not.toHaveBeenCalled();
    const response = await save(session);
    expect(response.status).toBe(201);
    const data = await response.json();
    expect(JSON.stringify(data)).not.toContain('test-vkid-1234');
    const stored = getRawCommunity(data.community.id)!;
    expect(decryptSecret(stored.tokenEncrypted, 'test-secret')).toBe('test-vkid-1234');
    expect((await save(session)).status).toBe(400);
    expect(vk).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('создаёт локальные паблики без VK и позволяет подключить токен позже с сохранением настроек', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const vk = vi.fn(async (url: string) => Response.json({ response: url.endsWith('/groups.getById')
    ? { groups: [{ id: 77, screen_name: 'club77', admin_level: 3 }] }
    : { upload_url: 'https://upload.example/photo' } }));
  vi.stubGlobal('fetch', vk);
  const request = (body: object, id?: string) => client(`http://127.0.0.1:${address.port}/api/communities${id ? `/${id}/token` : ''}`, {
    method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const { community } = await (await request({ name: 'Клуб' })).json();
    expect(community).toMatchObject({ name: 'Клуб', tokenHint: null, isDemo: false });
    expect((await request({ query: 'https://vk.com/another_club' })).status).toBe(201);
    expect((await request({ query: 'another_club' })).status).toBe(409);
    expect(vk).not.toHaveBeenCalled();
    updateCommunity(community.id, { systemPrompt: 'Кратко' });
    const linked = await request({ query: 'club77', token: 'local-key-1234' }, community.id);
    expect((await linked.json()).community).toMatchObject({
      id: community.id, name: 'Клуб', systemPrompt: 'Кратко', vkGroupId: 77, ownerId: -77, tokenHint: '••••1234',
    });
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('заменяет токен VK только после проверки роли и доступа к загрузке фото выбранного паблика', async () => {
  for (const id of [1, 2]) {
    createCommunity({
      id: String(id), name: `Клуб ${id}`, screenName: `club${id}`, vkGroupId: id, ownerId: -id,
      avatarUrl: null, color: '#fff', isDemo: id === 2, tokenEncrypted: 'old', tokenHint: null, defaultWorkflowId: null,
    });
  }
  updateCommunity('1', { systemPrompt: 'Стиль паблика' });
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const vk = vi.fn(async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('Authorization');
    if (auth === 'Bearer invalid') return Response.json({ error: { error_code: 5 } });
    if (url.endsWith('/photos.getWallUploadServer')) {
      if (auth === 'Bearer group-token') return Response.json({ error: { error_code: 27, error_msg: 'Group authorization failed' } });
      return Response.json({ response: { upload_url: 'https://upload.example/photo' } });
    }
    const id = auth === 'Bearer other-group' ? 42 : 1;
    const admin_level = auth === 'Bearer moderator' ? 1 : 2;
    return Response.json({ response: { groups: [{ id, admin_level }] } });
  });
  vi.stubGlobal('fetch', vk);
  const replace = (id: number, token: string) => client(`http://127.0.0.1:${address.port}/api/communities/${id}/token`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  });
  try {
    expect((await replace(2, 'new-key-1234')).status).toBe(400);
    expect((await replace(1, '  ')).status).toBe(400);
    expect(vk).not.toHaveBeenCalled();
    expect((await replace(1, 'invalid')).status).toBe(400);
    expect((await replace(1, 'other-group')).status).toBe(400);
    expect((await replace(1, 'moderator')).status).toBe(400);
    const denied = await replace(1, 'group-token');
    expect(denied.status).toBe(400);
    expect((await denied.json()).error.message).toContain('VK 27, photos.getWallUploadServer');
    expect(getRawCommunity('1')?.tokenEncrypted).toBe('old');
    vk.mockClear();
    const response = await replace(1, ' new-key-1234 ');
    expect(response.ok).toBe(true);
    const body = await response.json();
    expect(body.community).toMatchObject({ tokenHint: '••••1234', systemPrompt: 'Стиль паблика' });
    expect(body.community).not.toHaveProperty('tokenEncrypted');
    expect(JSON.stringify(body)).not.toContain('new-key-1234');
    expect(decryptSecret(getRawCommunity('1')!.tokenEncrypted, 'test-secret')).toBe('new-key-1234');
    expect(vk.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['groups.getById', 'photos.getWallUploadServer']);
    for (const [, init] of vk.mock.calls) expect(new URLSearchParams(String(init.body)).get('group_id')).toBe('1');
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});
