import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { LENGTHS } from '../src/constants.js';
import { inspectImageMetadata } from '../src/lib/exif.js';
import {
  DEMO_IMAGE_HEIGHT,
  DEMO_IMAGE_WIDTH,
  buildDemoImagePrompt,
  buildDemoPost,
  createDemoImage,
} from '../src/services/demo.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-demo-test-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function baseInput(overrides: Partial<Parameters<typeof buildDemoPost>[0]> = {}) {
  return {
    communityName: 'Демо-паблик «Вдохновение»',
    topic: 'Запуск нового сезона',
    length: 'medium',
    ...overrides,
  };
}

function hashtagsOf(postText: string): string[] {
  const blocks = postText.split('\n\n');
  return blocks[blocks.length - 1].split(' ');
}

/* ------------------------------------------------------------------ */
/* buildDemoPost                                                       */
/* ------------------------------------------------------------------ */

describe('buildDemoPost', () => {
  it('детерминирован: одинаковый ввод даёт одинаковый текст и промпт', () => {
    const first = buildDemoPost(baseInput());
    const second = buildDemoPost(baseInput());
    expect(first).toEqual(second);
    expect(first.imagePrompt).toBe(buildDemoImagePrompt({ topic: 'Запуск нового сезона', useSystemPrompt: true }));
  });

  it('начинается с подводки и системного CTA по умолчанию', () => {
    const { postText } = buildDemoPost(baseInput({ topic: 'Запуск нового сезона' }));
    expect(postText.startsWith('Коротко и по делу: Запуск нового сезона.')).toBe(true);
    expect(postText).toContain('Сохраняйте пост, чтобы не потерять');
  });

  it('при useSystemPrompt: false меняет подводку, тело и призыв к действию', () => {
    const bypass = buildDemoPost(baseInput({ useSystemPrompt: false }));
    const normal = buildDemoPost(baseInput());

    expect(bypass.postText.startsWith('Свободная подача — о главном: Запуск нового сезона.')).toBe(true);
    expect(bypass.postText).not.toBe(normal.postText);
    expect(bypass.postText).toContain('напишите в комментариях, что добавили бы вы');
    expect(bypass.postText).not.toContain('Сохраняйте пост, чтобы не потерять');
    expect(bypass.imagePrompt).not.toBe(normal.imagePrompt);
  });

  it('подставляет средний объём для неизвестного значения', () => {
    const fallback = buildDemoPost(baseInput({ length: 'unknown' }));
    const medium = buildDemoPost(baseInput({ length: 'medium' }));
    expect(fallback).toEqual(medium);
    expect(fallback.postText.split('\n\n')).toHaveLength(5);
  });

  it('соблюдает выбранный объём: short < medium < long по количеству абзацев', () => {
    const short = buildDemoPost(baseInput({ length: 'short' })).postText;
    const medium = buildDemoPost(baseInput({ length: 'medium' })).postText;
    const long = buildDemoPost(baseInput({ length: 'long' })).postText;

    // Абзацы + строка хештегов.
    expect(short.split('\n\n')).toHaveLength(4);
    expect(medium.split('\n\n')).toHaveLength(5);
    expect(long.split('\n\n')).toHaveLength(6);
    expect(short.length).toBeLessThan(medium.length);
    expect(medium.length).toBeLessThan(long.length);
  });

  it('обход системного промпта не меняет количество абзацев для каждого объёма', () => {
    const paragraphCounts: Record<string, number> = { short: 4, medium: 5, long: 6 };
    for (const length of LENGTHS) {
      const bypass = buildDemoPost(baseInput({ length: length.id, useSystemPrompt: false }));
      expect(bypass.postText.split('\n\n')).toHaveLength(paragraphCounts[length.id]);
      expect(bypass.postText).toContain('Свободная подача — о главном');
    }
  });

  it('добавляет 3–5 хештегов в конце: слова темы и общие теги', () => {
    const { postText } = buildDemoPost(baseInput({ topic: 'Как начать бегать по утрам!' }));
    const tags = hashtagsOf(postText);
    expect(tags).toEqual(['#начать', '#бегать', '#утрам', '#сообщество', '#полезное']);
    expect(postText.endsWith('\n\n#начать #бегать #утрам #сообщество #полезное')).toBe(true);
  });

  it('не добавляет больше пяти хештегов даже для длинной темы', () => {
    const { postText } = buildDemoPost(
      baseInput({ topic: 'Путешествия фотография архитектура музыка кулинария природа спорт книги' }),
    );
    const tags = hashtagsOf(postText);
    expect(tags.length).toBeGreaterThanOrEqual(3);
    expect(tags.length).toBeLessThanOrEqual(5);
    for (const tag of tags) {
      expect(tag.startsWith('#')).toBe(true);
      expect(tag.length).toBeGreaterThan(1);
    }
    expect(tags[tags.length - 2]).toBe('#сообщество');
    expect(tags[tags.length - 1]).toBe('#полезное');
  });

  it('добавляет только общие хештеги, если в теме нет подходящих слов', () => {
    const { postText } = buildDemoPost(baseInput({ topic: 'Что!?' }));
    expect(hashtagsOf(postText)).toEqual(['#пост', '#сообщество', '#полезное']);
  });

  it('нормализует пробелы и убирает знаки препинания в конце темы', () => {
    const { postText, imagePrompt } = buildDemoPost(
      baseInput({ topic: '  Тема\n с   переносами?!  ' }),
    );
    expect(postText).toContain('Коротко и по делу: Тема с переносами.');
    expect(postText).not.toContain('?!');
    expect(imagePrompt).not.toContain('Тема');
  });

  it('содержит достаточно длинный текст для каждого объёма и режима промпта', () => {
    for (const length of LENGTHS) {
      for (const useSystemPrompt of [true, false]) {
        const result = buildDemoPost(baseInput({ length: length.id, useSystemPrompt }));
        expect(result.postText.length).toBeGreaterThan(200);
        expect(result.imagePrompt.length).toBeGreaterThan(150);
        expect(hashtagsOf(result.postText).length).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* buildDemoImagePrompt                                                */
/* ------------------------------------------------------------------ */

describe('buildDemoImagePrompt', () => {
  it('детерминирован для одинаковых входных данных', () => {
    const input = { topic: 'Утренняя зарядка', useSystemPrompt: true };
    expect(buildDemoImagePrompt(input)).toBe(buildDemoImagePrompt(input));
  });

  it('меняет промпт при обходе системного промпта', () => {
    const normal = buildDemoImagePrompt({ topic: 'Утренняя зарядка', useSystemPrompt: true });
    const bypass = buildDemoImagePrompt({ topic: 'Утренняя зарядка', useSystemPrompt: false });
    expect(bypass).not.toBe(normal);
  });

  it('для useSystemPrompt: undefined использует системный режим', () => {
    expect(buildDemoImagePrompt({ topic: 'Тема' })).toBe(
      buildDemoImagePrompt({ topic: 'Тема', useSystemPrompt: true }),
    );
  });

  it('содержит обязательные требования к изображению', () => {
    const prompt = buildDemoImagePrompt({ topic: 'Тема', useSystemPrompt: true });
    expect(prompt.startsWith('Editorial illustration for a VK community post: ')).toBe(true);
    expect(prompt).toContain('color palette,');
    expect(prompt).toContain('Horizontal 16:9 composition');
    expect(prompt.endsWith('no text, no letters, no logos, no watermarks.')).toBe(true);
    expect(prompt).not.toContain('Тема');
  });

  it('учитывает тему и режим при выборе палитры, стиля и света', () => {
    const variants = new Set<string>();
    const topics = ['Тема A', 'Тема B', 'Тема C', 'Тема D', 'Тема E', 'Тема F'];
    for (const topic of topics) {
      for (const useSystemPrompt of [true, false]) {
        variants.add(buildDemoImagePrompt({ topic, useSystemPrompt }));
      }
    }
    // Разные seed должны давать заметно больше одной комбинации палитры/стиля/света.
    expect(variants.size).toBeGreaterThan(10);
  });
});

/* ------------------------------------------------------------------ */
/* createDemoImage                                                     */
/* ------------------------------------------------------------------ */

describe('createDemoImage', () => {
  it('создаёт корректный PNG 1280×800 с непрозрачным изображением', { timeout: 30_000 }, () => {
    const output = path.join(tempDir, 'image.png');
    const size = createDemoImage('a calm blue landscape with glowing waves', output);

    expect(size).toEqual({ width: 1280, height: 800 });
    expect(size.width).toBe(DEMO_IMAGE_WIDTH);
    expect(size.height).toBe(DEMO_IMAGE_HEIGHT);

    const buffer = fs.readFileSync(output);
    // Сигнатура PNG.
    expect(buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(buffer.length).toBeGreaterThan(10_000);

    const png = PNG.sync.read(buffer);
    expect(png.width).toBe(1280);
    expect(png.height).toBe(800);
    expect(png.data.length).toBe(1280 * 800 * 4);

    const colors = new Set<number>();
    let fullyOpaque = true;
    for (let index = 0; index < png.data.length; index += 4) {
      if (png.data[index + 3] !== 255) fullyOpaque = false;
      // Учитываем каждый 97-й пиксель, чтобы не перебирать все цвета впустую.
      if ((index / 4) % 97 === 0) {
        colors.add((png.data[index] << 16) | (png.data[index + 1] << 8) | png.data[index + 2]);
      }
    }
    expect(fullyOpaque).toBe(true);
    expect(colors.size).toBeGreaterThan(50);
  });

  it('добавляет текстовые метаданные, которые видны в EXIF-отчёте', { timeout: 30_000 }, () => {
    const output = path.join(tempDir, 'meta.png');
    createDemoImage('a deterministic demo prompt with metadata', output);

    const report = inspectImageMetadata(fs.readFileSync(output));
    expect(report.format).toBe('png');
    expect(report.hasMetadata).toBe(true);
    expect(report.groups).toContain('text');
    const software = report.fields.find((field) => field.group === 'text' && field.label === 'Программа');
    expect(software?.value).toBe('GenPanel Demo');
    const description = report.fields.find((field) => field.group === 'text' && field.label === 'Описание');
    expect(description?.value).toContain('a deterministic demo prompt with metadata');
  });

  it('детерминирован: одинаковый промпт даёт одинаковые байты', { timeout: 30_000 }, () => {
    const first = path.join(tempDir, 'same-1.png');
    const second = path.join(tempDir, 'same-2.png');
    createDemoImage('deterministic prompt', first);
    createDemoImage('deterministic prompt', second);
    expect(fs.readFileSync(first).equals(fs.readFileSync(second))).toBe(true);
  });

  it('разные промпты дают разные изображения', { timeout: 30_000 }, () => {
    const first = path.join(tempDir, 'diff-1.png');
    const second = path.join(tempDir, 'diff-2.png');
    createDemoImage('prompt one', first);
    createDemoImage('prompt two', second);
    expect(fs.readFileSync(first).equals(fs.readFileSync(second))).toBe(false);
  });
});
