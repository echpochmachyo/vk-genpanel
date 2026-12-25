import { describe, expect, it } from 'vitest';
import {
  colorFromString,
  hashString,
  lowerFirst,
  mulberry32,
  newId,
  normalizeCommunityQuery,
  nowIso,
  stripTrailingPunctuation,
  truncate,
} from '../src/lib/text.js';

describe('normalizeCommunityQuery', () => {
  it.each([
    ['https://vk.com/club12345', '12345', 12345],
    ['https://m.vk.com/public777', '777', 777],
    ['http://www.vk.ru/club42/', '42', 42],
    ['vk.com/wall-123_456', '123', 123],
    ['https://vk.com/wall123_456?w=wall-123_456#top', '123', 123],
    ['https://vk.com/myshort?w=wall-1_2#x', 'myshort', null],
    ['vk.com/myshort/', 'myshort', null],
    ['@myshort', 'myshort', null],
    ['  @myshort  ', 'myshort', null],
    ['-12345', '12345', 12345],
    ['12345', '12345', 12345],
  ])('нормализует %j → %j', (raw, query, numericGroupId) => {
    expect(normalizeCommunityQuery(raw)).toEqual({ query, numericGroupId });
  });

  it.each(['', '   ', '0', '-0', 'https://vk.com/club0', 'https://vk.com/wall0_5'])(
    'возвращает пустой запрос для %j',
    (raw) => {
      expect(normalizeCommunityQuery(raw)).toEqual({ query: '', numericGroupId: null });
    },
  );

  it('отклоняет слишком большие числа', () => {
    expect(normalizeCommunityQuery('99999999999999999999')).toEqual({ query: '', numericGroupId: null });
  });

  it('поддерживает ссылки vkvideo.ru', () => {
    expect(normalizeCommunityQuery('https://vkvideo.ru/club55')).toEqual({ query: '55', numericGroupId: 55 });
  });
});

describe('truncate', () => {
  it('схлопывает пробелы и не трогает короткий текст', () => {
    expect(truncate('  привет   мир  ', 20)).toBe('привет мир');
  });

  it('обрезает длинный текст и добавляет многоточие', () => {
    const result = truncate('один два три четыре пять', 12);
    expect(result.endsWith('…')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(12);
    expect(result).toBe('один два тр…');
  });

  it('не оставляет пробел перед многоточием', () => {
    const result = truncate('word word word', 6);
    expect(result).toBe('word…');
  });

  it('корректно обрабатывает maxLength = 1', () => {
    expect(truncate('привет', 1)).toBe('…');
  });
});

describe('stripTrailingPunctuation', () => {
  it('убирает пробелы и знаки препинания в конце', () => {
    expect(stripTrailingPunctuation('  Тема поста!?… ')).toBe('Тема поста');
    expect(stripTrailingPunctuation('Без знаков')).toBe('Без знаков');
    expect(stripTrailingPunctuation('...')).toBe('');
  });

  it('не трогает знаки в середине', () => {
    expect(stripTrailingPunctuation('Что? Где? Когда.')).toBe('Что? Где? Когда');
  });
});

describe('lowerFirst', () => {
  it('понижает первую букву, включая кириллицу', () => {
    expect(lowerFirst('Привет, мир')).toBe('привет, мир');
    expect(lowerFirst('Hello')).toBe('hello');
  });

  it('возвращает пустую строку как есть', () => {
    expect(lowerFirst('')).toBe('');
  });

  it('не меняет остальной регистр', () => {
    expect(lowerFirst('АБВГД')).toBe('аБВГД');
  });
});

describe('hashString / mulberry32 / colorFromString', () => {
  it('hashString детерминирован и возвращает 32-битное беззнаковое число', () => {
    const first = hashString('демо-пост');
    expect(first).toBe(hashString('демо-пост'));
    expect(Number.isInteger(first)).toBe(true);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(0xffffffff);
    expect(hashString('другой текст')).not.toBe(first);
  });

  it('mulberry32 воспроизводит последовательность по seed', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const first = [a(), a(), a()];
    const second = [b(), b(), b()];
    expect(first).toEqual(second);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    expect(mulberry32(43)()).not.toBe(mulberry32(42)());
  });

  it('colorFromString детерминирован и возвращает цвет из палитры', () => {
    const color = colorFromString('Мой паблик');
    expect(color).toBe(colorFromString('Мой паблик'));
    expect(color).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe('newId / nowIso', () => {
  it('newId возвращает уникальные UUID', () => {
    const a = newId();
    const b = newId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('nowIso возвращает корректную ISO-дату', () => {
    const value = nowIso();
    expect(Number.isNaN(Date.parse(value))).toBe(false);
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
