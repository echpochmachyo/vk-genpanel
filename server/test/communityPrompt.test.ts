import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { db, initSchema } from '../src/db.js';
import { DEFAULT_SYSTEM_PROMPT } from '../src/services/openai.js';
import { createCommunity, getCommunity, setDbSetting } from '../src/store.js';

vi.mock('../src/config.js', async (original) => ({
  ...await original<typeof import('../src/config.js')>(),
  DB_PATH: ':memory:',
  ensureDataDirs: () => {},
}));

it('переносит общий промпт и использует независимые настройки пабликов при генерации', async () => {
  vi.stubEnv('OPENAI_BASE_URL', 'https://provider.example/v1');
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  vi.stubEnv('OPENAI_MODEL', 'test-model');
  vi.stubEnv('DEMO_MODE', 'false');
  initSchema();
  const add = (id: number) => createCommunity({
    id: String(id), name: `Клуб ${id}`, screenName: `club${id}`, vkGroupId: id, ownerId: -id,
    avatarUrl: null, color: '#fff', isDemo: false, tokenEncrypted: '', tokenHint: null, defaultWorkflowId: null,
  });
  add(1);
  add(2);
  db.exec('ALTER TABLE communities DROP COLUMN system_prompt');
  setDbSetting('system_prompt', 'Прежний стиль');
  initSchema();
  expect(getCommunity('1')?.systemPrompt).toBe('Прежний стиль');
  expect(add(3).systemPrompt).toBeNull();

  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Сервер недоступен');
  const client = fetch;
  const prompts: Array<string | undefined> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body));
    prompts.push(messages.find((m: { role: string }) => m.role === 'system')?.content);
    return Response.json({ choices: [{ message: { content: '{"post_text":"Текст","image_prompt":"cat"}' } }] });
  });
  async function request(id: number, body: object, generate = false) {
    const url = `http://127.0.0.1:${address.port}/api/communities/${id}${generate ? '/posts/generate' : ''}`;
    const response = await client(url, {
      method: generate ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(response.ok, await response.text()).toBe(true);
  }
  try {
    await request(1, { systemPrompt: 'Пиши кратко' });
    await request(1, { defaultWorkflowId: null });
    await request(1, { topic: 'Тема' }, true);
    await request(2, { topic: 'Тема' }, true);
    await request(1, { topic: 'Тема', useSystemPrompt: false }, true);
    await request(1, { systemPrompt: '  ' });
    initSchema();
    await request(1, { topic: 'Тема' }, true);
    expect(prompts).toEqual(['Пиши кратко', 'Прежний стиль', undefined, DEFAULT_SYSTEM_PROMPT]);
  } finally {
    server.close();
    db.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
