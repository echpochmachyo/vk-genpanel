import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { db, initSchema } from '../src/db.js';
import { createCommunity, getPost } from '../src/store.js';

vi.mock('../src/config.js', async (original) => ({
  ...await original<typeof import('../src/config.js')>(),
  DB_PATH: ':memory:',
  ensureDataDirs: () => {},
}));

it('создаёт ручные черновики без вызова модели и не обрезает поля', async () => {
  initSchema();
  createCommunity({
    id: 'local', name: 'Паблик', screenName: '', vkGroupId: -1, ownerId: 0,
    avatarUrl: null, color: '#fff', isDemo: false, tokenEncrypted: '', tokenHint: null, defaultWorkflowId: null,
  });
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const external = vi.fn();
  vi.stubGlobal('fetch', external);
  const save = (body: object) => client('http://127.0.0.1:' + address.port + '/api/communities/local/posts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const postText = 'Первый абзац\n\n  Второй абзац 🌿';
    const imagePrompt = 'Лес после дождя';
    for (const body of [{ postText, imagePrompt }, { postText }, { imagePrompt }]) {
      const response = await save(body);
      expect(response.status).toBe(201);
      const { post } = await response.json();
      expect(getPost(post.id)).toMatchObject({
        status: 'draft', length: 'manual', useSystemPrompt: false,
        postText: body.postText ?? '', imagePrompt: body.imagePrompt ?? '',
      });
    }
    for (const invalid of [{}, { postText: '  ' }, { postText: 'a'.repeat(20001) }, { imagePrompt: 'a'.repeat(5001) }]) {
      expect((await save(invalid)).status).toBe(400);
    }
    expect(external).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    server.close();
    db.close();
  }
});
