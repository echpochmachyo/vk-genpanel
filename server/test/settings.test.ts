import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db.js';
import { encryptSecret } from '../src/lib/crypto.js';
import { getResolvedSettings, updateSettings } from '../src/services/settings.js';
import { getAllDbSettings, setDbSetting } from '../src/store.js';

vi.mock('../src/db.js', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  return { db };
});

beforeEach(() => {
  db.exec('DELETE FROM settings');
  vi.stubEnv('APP_SECRET', 'test-secret');
  for (const name of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENROUTER_API_BASE', 'OPENROUTER_API_KEY', 'OPENROUTER_MODEL']) {
    vi.stubEnv(name, undefined);
  }
});

describe('Настройки провайдера', () => {
  it('читает старый ключ только для прежнего провайдера', () => {
    setDbSetting('openrouter_api_key', encryptSecret('legacy-key', 'test-secret'));
    expect(getResolvedSettings()).toMatchObject({ openaiBaseUrl: 'https://openrouter.ai/api/v1', openaiApiKey: 'legacy-key' });
    vi.stubEnv('OPENAI_BASE_URL', 'https://other.example/v1');
    expect(getResolvedSettings().openaiKeySet).toBe(false);
  });

  it('привязывает зашифрованный ключ к URL и скрывает его в публичных настройках', () => {
    const settings = updateSettings({ openaiBaseUrl: 'http://localhost:1234/v1/', openaiApiKey: 'test-key-1234', textModel: 'local' });
    expect(settings).toMatchObject({ openaiBaseUrl: 'http://localhost:1234/v1', openaiKeySet: true });
    expect(settings).not.toHaveProperty('openaiApiKey');
    expect(getAllDbSettings().openai_api_key).not.toContain('test-key-1234');
    expect(() => updateSettings({ openaiBaseUrl: 'https://other.example/v1' })).toThrow();
    expect(() => updateSettings({ textModel: 'other', comfyUrl: 'invalid' })).toThrow();
    expect(getResolvedSettings()).toMatchObject({ openaiApiKey: 'test-key-1234', textModel: 'local', openaiBaseUrl: settings.openaiBaseUrl });
    updateSettings({ openaiBaseUrl: 'https://other.example/v1', openaiApiKey: 'new-key' });
    expect(getResolvedSettings().openaiApiKey).toBe('new-key');
  });

  it('явное удаление ключа перекрывает переменную окружения', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://api.example/v1');
    vi.stubEnv('OPENAI_API_KEY', 'env-key');
    expect(getResolvedSettings().openaiApiKey).toBe('env-key');
    expect(updateSettings({ clearOpenaiKey: true }).openaiKeySet).toBe(false);
  });
});
