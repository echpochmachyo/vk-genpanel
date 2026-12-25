import fs from 'node:fs';
import { PNG } from 'pngjs';
import { lengthById } from '../constants.js';
import { embedPngTextChunks } from '../lib/exif.js';
import { hashString, mulberry32, stripTrailingPunctuation } from '../lib/text.js';

export interface DemoPostInput {
  communityName: string;
  topic: string;
  length: string;
  useSystemPrompt?: boolean;
}

const STOP_WORDS = new Set([
  'которые', 'которая', 'которое', 'чтобы', 'будет', 'этого', 'очень', 'можно', 'нужно', 'когда',
  'после', 'перед', 'через', 'также', 'более', 'менее', 'какой', 'такой', 'ваши', 'ваших', 'наши',
  'наших', 'этой', 'этом', 'этих', 'всех', 'всего', 'своих', 'своими', 'расскажи', 'расскажите',
  'сообщества', 'сообществе', 'паблика', 'поста', 'пост', 'тему', 'теме', 'тема', 'важно', 'вас',
]);

function buildHashtags(topic: string): string {
  const words = topic
    .toLocaleLowerCase('ru')
    .replace(/ё/g, 'е')
    .split(/[^a-zа-я0-9]+/iu)
    .map((word) => word.replace(/[^a-zа-я0-9]/giu, ''))
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));

  const tags = new Set<string>();
  for (const word of words) {
    if (tags.size >= 3) break;
    tags.add(`#${word.slice(0, 22)}`);
  }
  if (tags.size < 3) tags.add('#пост');
  tags.add('#сообщество');
  tags.add('#полезное');
  return Array.from(tags).slice(0, 5).join(' ');
}

const BODIES_WITH_PROMPT = [
  'Собрали главное, что поможет быстро сориентироваться в теме и применить знания на практике.',
  'Разберём ключевые моменты по порядку: что важно знать, с чего начать и на что обратить внимание.',
  'Сохраните этот пост, чтобы вернуться к нему позже, и поделитесь с теми, кому тема будет полезна.',
];

const BODIES_WITHOUT_PROMPT = [
  'Начнём с сути: ниже — основные мысли по теме без строгих рамок и заранее заданной структуры.',
  'Такой формат оставляет больше свободы: подачу и акценты можно поменять в редакторе перед публикацией.',
  'Добавьте свои детали и примеры — так текст станет ближе именно вашей аудитории.',
];

export function buildDemoPost(input: DemoPostInput): { postText: string; imagePrompt: string } {
  const topic = stripTrailingPunctuation(input.topic.replace(/\s+/g, ' '));
  const length = lengthById(input.length);
  const bypass = input.useSystemPrompt === false;

  const lead = bypass ? `Свободная подача — о главном: ${topic}.` : `Коротко и по делу: ${topic}.`;
  const bodies = bypass ? BODIES_WITHOUT_PROMPT : BODIES_WITH_PROMPT;
  const cta = bypass
    ? 'Если тема откликается, напишите в комментариях, что добавили бы вы, и сохраните пост на будущее.'
    : 'Сохраняйте пост, чтобы не потерять, и делитесь в комментариях своим опытом — нам интересно ваше мнение!';

  let paragraphs: string[];
  if (length.id === 'short') {
    paragraphs = [lead, bodies[0], cta];
  } else if (length.id === 'long') {
    paragraphs = [lead, bodies[0], bodies[1], bodies[2], cta];
  } else {
    paragraphs = [lead, bodies[0], bodies[1], cta];
  }

  const postText = `${paragraphs.join('\n\n')}\n\n${buildHashtags(topic)}`;
  return { postText, imagePrompt: buildDemoImagePrompt({ topic, useSystemPrompt: !bypass }) };
}

const CONCEPTS = [
  'a vivid conceptual scene that illustrates the theme of the post',
  'a dramatic reveal moment with a glowing centerpiece emerging into focus, a sense of anticipation',
  'a clean modular arrangement of luminous geometric blocks building upward, clarity and order',
  'a curated gallery of luminous objects arranged in a balanced composition, a sense of discovery',
  'dynamic abstract signal waves radiating from a bright core, a feeling of fresh momentum',
];

const PALETTES = [
  'deep indigo and electric blue with warm amber highlights',
  'emerald and midnight teal with soft peach accents',
  'royal violet and coral with creamy highlights',
  'burnt orange and graphite with cool cyan accents',
  'midnight navy and aqua with golden accents',
];

const STYLES = [
  'polished 3D editorial illustration with soft volumetric shapes',
  'modern digital matte painting with cinematic depth',
  'premium abstract 3D render with glass and light effects',
  'stylized conceptual illustration with gentle film grain',
];

const LIGHTS = [
  'soft cinematic rim lighting and a gentle glow from within',
  'dramatic side light with smooth gradients and sparkling highlights',
  'warm diffused light with cool shadows and luminous reflections',
  'soft studio lighting with a subtle halo around the focal point',
];

export function buildDemoImagePrompt(input: { topic: string; useSystemPrompt?: boolean }): string {
  const seed = hashString(`${input.topic}|${input.useSystemPrompt === false ? 'bypass' : 'system'}`);
  const rng = mulberry32(seed);
  const concept = CONCEPTS[Math.floor(rng() * CONCEPTS.length)];
  const palette = PALETTES[Math.floor(rng() * PALETTES.length)];
  const style = STYLES[Math.floor(rng() * STYLES.length)];
  const light = LIGHTS[Math.floor(rng() * LIGHTS.length)];
  return `Editorial illustration for a VK community post: ${concept}. ${palette} color palette, ${light}, ${style}. Horizontal 16:9 composition, strong focal point, generous negative space, premium modern social media visual, rich detail, no text, no letters, no logos, no watermarks.`;
}

/* ------------------------------------------------------------------ */
/* Демо-изображение (абстрактная градиентная композиция)               */
/* ------------------------------------------------------------------ */

interface DemoPalette {
  from: [number, number, number];
  to: [number, number, number];
  glows: Array<[number, number, number]>;
}

const IMAGE_PALETTES: DemoPalette[] = [
  { from: [11, 16, 44], to: [58, 34, 118], glows: [[92, 124, 255], [173, 139, 250], [255, 166, 120]] },
  { from: [6, 30, 36], to: [12, 82, 84], glows: [[72, 220, 180], [255, 196, 110], [108, 146, 255]] },
  { from: [48, 15, 42], to: [112, 30, 70], glows: [[255, 120, 140], [255, 186, 120], [136, 110, 255]] },
  { from: [34, 22, 12], to: [104, 52, 22], glows: [[255, 160, 80], [255, 214, 130], [96, 170, 255]] },
  { from: [10, 24, 50], to: [26, 66, 124], glows: [[90, 200, 255], [170, 150, 255], [255, 205, 130]] },
];

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

export const DEMO_IMAGE_WIDTH = 1280;
export const DEMO_IMAGE_HEIGHT = 800;

export function createDemoImage(prompt: string, outPath: string): { width: number; height: number } {
  const seed = hashString(prompt);
  const rng = mulberry32(seed);
  const palette = IMAGE_PALETTES[seed % IMAGE_PALETTES.length];
  const width = DEMO_IMAGE_WIDTH;
  const height = DEMO_IMAGE_HEIGHT;
  const aspect = width / height;

  const blobs = palette.glows.map((color, index) => ({
    color,
    cx: [0.18, 0.82, 0.52][index] + (rng() - 0.5) * 0.22,
    cy: [0.72, 0.28, 0.86][index] + (rng() - 0.5) * 0.24,
    sx: 0.28 + rng() * 0.18,
    sy: 0.24 + rng() * 0.16,
    strength: 0.52 + rng() * 0.26,
  }));

  const phase = rng() * Math.PI * 2;
  const ribbonTilt = -0.2 + rng() * 0.4;
  const ribbonBase = 0.46 + rng() * 0.12;
  const ringCx = 0.68 + rng() * 0.12;
  const ringCy = 0.34 + rng() * 0.16;
  const ringRadius = 0.21 + rng() * 0.07;

  const png = new PNG({ width, height });

  for (let py = 0; py < height; py += 1) {
    const y = py / (height - 1);
    for (let px = 0; px < width; px += 1) {
      const x = px / (width - 1);
      const t = Math.min(1, Math.max(0, x * 0.62 + y * 0.38));
      const smooth = t * t * (3 - 2 * t);

      let r = palette.from[0] + (palette.to[0] - palette.from[0]) * smooth;
      let g = palette.from[1] + (palette.to[1] - palette.from[1]) * smooth;
      let b = palette.from[2] + (palette.to[2] - palette.from[2]) * smooth;

      for (const blob of blobs) {
        const dx = (x - blob.cx) / blob.sx;
        const dy = (y - blob.cy) / blob.sy;
        const k = Math.exp(-(dx * dx + dy * dy) * 1.5) * blob.strength;
        r += blob.color[0] * k * 0.62;
        g += blob.color[1] * k * 0.62;
        b += blob.color[2] * k * 0.62;
      }

      // Светящаяся волна-лента
      const ribbonCenter =
        ribbonBase + 0.11 * Math.sin(x * 4.6 + phase) + 0.06 * Math.sin(x * 10.5 + phase * 1.7) + (x - 0.5) * ribbonTilt;
      const rd = y - ribbonCenter;
      const band = Math.exp(-(rd * rd) / 0.0032);
      r += 255 * band * 0.3 + blobs[0].color[0] * band * 0.34;
      g += 244 * band * 0.28 + blobs[0].color[1] * band * 0.34;
      b += 255 * band * 0.34 + blobs[0].color[2] * band * 0.34;

      // Тонкое светящееся кольцо
      const rx = (x - ringCx) * aspect;
      const ry = y - ringCy;
      const dist = Math.sqrt(rx * rx + ry * ry);
      const ring = Math.exp(-Math.pow(dist - ringRadius, 2) / 0.00045);
      r += 255 * ring * 0.32 + blobs[1].color[0] * ring * 0.22;
      g += 250 * ring * 0.32 + blobs[1].color[1] * ring * 0.22;
      b += 255 * ring * 0.36 + blobs[1].color[2] * ring * 0.22;

      // Мягкая виньетка и лёгкое зерно
      const vx = x - 0.5;
      const vy = y - 0.5;
      const vignette = 1 - 0.34 * (vx * vx + vy * vy) * 2.2;
      const grain = (rng() - 0.5) * 9;

      const index = (py * width + px) * 4;
      png.data[index] = clampByte(r * vignette + grain);
      png.data[index + 1] = clampByte(g * vignette + grain);
      png.data[index + 2] = clampByte(b * vignette + grain);
      png.data[index + 3] = 255;
    }
  }

  const pngBuffer = PNG.sync.write(png, { colorType: 2 });
  // Добавляем текстовые метаданные, чтобы в демо-режиме можно было проверить просмотр и очистку EXIF.
  const withMetadata = embedPngTextChunks(pngBuffer, {
    Software: 'GenPanel Demo',
    Description: prompt.slice(0, 200),
  });
  fs.writeFileSync(outPath, withMetadata);
  return { width, height };
}
