import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, secretHint } from '../src/lib/crypto.js';

const SECRET = 'app-secret-for-tests';
const SAMPLE = 'vk1.a.очень-секретный-токен-с-кириллицей-и-символами-+-/=';

describe('encryptSecret / decryptSecret', () => {
  it('шифрует и расшифровывает строку с префиксом enc:v1:', () => {
    const encrypted = encryptSecret(SAMPLE, SECRET);
    expect(encrypted.startsWith('enc:v1:')).toBe(true);
    expect(encrypted).not.toContain(SAMPLE);
    expect(encrypted).not.toContain('секретный');
    expect(decryptSecret(encrypted, SECRET)).toBe(SAMPLE);
  });

  it('шифрует пустую строку и длинные значения', () => {
    expect(decryptSecret(encryptSecret('', SECRET), SECRET)).toBe('');
    const long = 'x'.repeat(10_000);
    expect(decryptSecret(encryptSecret(long, SECRET), SECRET)).toBe(long);
  });

  it('использует случайный IV: одинаковые тексты дают разные шифртексты', () => {
    const first = encryptSecret('одинаковый текст', SECRET);
    const second = encryptSecret('одинаковый текст', SECRET);
    expect(first).not.toBe(second);
    expect(decryptSecret(first, SECRET)).toBe('одинаковый текст');
    expect(decryptSecret(second, SECRET)).toBe('одинаковый текст');
  });

  it('не расшифровывает с другим секретом', () => {
    const encrypted = encryptSecret(SAMPLE, SECRET);
    expect(() => decryptSecret(encrypted, 'другой-секрет')).toThrow();
  });

  it('обнаруживает повреждение шифртекста', () => {
    const encrypted = encryptSecret(SAMPLE, SECRET);
    const payload = encrypted.slice('enc:v1:'.length);
    const raw = Buffer.from(payload, 'base64');
    raw[raw.length - 1] ^= 0xff;
    const corrupted = `enc:v1:${raw.toString('base64')}`;
    expect(() => decryptSecret(corrupted, SECRET)).toThrow();
  });

  it('отклоняет неподдерживаемый формат', () => {
    expect(() => decryptSecret('plain-token', SECRET)).toThrow('Неподдерживаемый формат');
    expect(() => decryptSecret('enc:v2:abcdef', SECRET)).toThrow('Неподдерживаемый формат');
  });

  it('отклоняет слишком короткий payload', () => {
    expect(() => decryptSecret('enc:v1:AAAA', SECRET)).toThrow('Повреждённый');
  });
});

describe('secretHint', () => {
  it('показывает только последние 4 символа', () => {
    expect(secretHint('sk-or-v1-abcdef1234')).toBe('••••1234');
    expect(secretHint('  token-9876  ')).toBe('••••9876');
  });

  it('скрывает короткие секреты целиком', () => {
    expect(secretHint('abcd')).toBe('••••');
    expect(secretHint('abc')).toBe('••••');
    expect(secretHint('  a  ')).toBe('••••');
  });

  it('возвращает null для пустых значений', () => {
    expect(secretHint('')).toBeNull();
    expect(secretHint('   ')).toBeNull();
    expect(secretHint(null)).toBeNull();
    expect(secretHint(undefined)).toBeNull();
  });
});
