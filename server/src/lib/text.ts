import crypto from 'node:crypto';

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Детерминированный цвет из палитры по строке. */
const AVATAR_COLORS = [
  '#5B7CFA',
  '#8B5CF6',
  '#EC4899',
  '#F97316',
  '#10B981',
  '#06B6D4',
  '#EAB308',
  '#F43F5E',
  '#6366F1',
  '#14B8A6',
];

export function colorFromString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return AVATAR_COLORS[Math.abs(hash >>> 0) % AVATAR_COLORS.length];
}

/**
 * Принимает ID сообщества, короткое имя или ссылку ВКонтакте.
 * Возвращает значение для groups.getById (числовой ID без минуса или short name).
 */
export function normalizeCommunityQuery(raw: string): { query: string; numericGroupId: number | null } {
  let value = raw.trim();
  if (!value) return { query: '', numericGroupId: null };

  value = value.replace(/^https?:\/\//i, '');
  value = value.replace(/^(m\.|www\.)?vk\.(com|ru)\//i, '');
  value = value.replace(/^(m\.|www\.)?vkvideo\.ru\//i, '');
  value = value.replace(/^@/, '');
  value = value.split(/[?#]/)[0];
  value = value.replace(/\/+$/, '');

  // Ссылка вида vk.com/wall-123_456 или vk.com/public123
  const wallMatch = value.match(/^wall(-?\d+)_\d+$/i);
  if (wallMatch) value = wallMatch[1];
  const publicMatch = value.match(/^(?:public|club)(\d+)$/i);
  if (publicMatch) value = publicMatch[1];

  if (/^-?\d+$/.test(value)) {
    const numeric = Math.abs(Number.parseInt(value, 10));
    if (!Number.isSafeInteger(numeric) || numeric <= 0) {
      return { query: '', numericGroupId: null };
    }
    return { query: String(numeric), numericGroupId: numeric };
  }

  return { query: value, numericGroupId: null };
}

export function truncate(text: string, maxLength: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return clean.slice(0, Math.max(0, maxLength - 1)).trimEnd() + '…';
}

export function stripTrailingPunctuation(text: string): string {
  return text.trim().replace(/[\s.!?…]+$/u, '');
}

export function lowerFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toLocaleLowerCase('ru') + text.slice(1);
}

export function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
