import { once } from 'node:events';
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
