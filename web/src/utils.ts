import type { ExifGroup, PostStatus } from './types';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat('ru-RU').format(n);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
}

export function initials(name: string): string {
  const clean = name.replace(/[«»"']/g, ' ').replace(/^демо-паблик\s*/i, '').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'VK';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function getDomain(url: string | null | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export interface StatusMeta {
  label: string;
  tone: 'neutral' | 'violet' | 'amber' | 'green' | 'blue' | 'red';
  description: string;
}

export function statusMeta(status: PostStatus): StatusMeta {
  switch (status) {
    case 'draft':
      return { label: 'Черновик', tone: 'neutral', description: 'Нужна иллюстрация' };
    case 'generating':
      return { label: 'Генерация…', tone: 'violet', description: 'ComfyUI создаёт изображение' };
    case 'ready':
      return { label: 'Готов к публикации', tone: 'green', description: 'Текст и изображение готовы' };
    case 'publishing':
      return { label: 'Публикация…', tone: 'amber', description: 'Отправляем запись во ВКонтакте' };
    case 'published':
      return { label: 'Опубликован', tone: 'blue', description: 'Запись уже на стене сообщества' };
  }
}

export function workflowBindingLabel(nodeId: string | null, input: string | null): string {
  if (!nodeId) return 'не используется';
  return `узел ${nodeId}${input !== null && input !== '' ? ` · ${input}` : ''}`;
}

export function formatTimestamp(unixSeconds?: number | null): string {
  if (!unixSeconds) return 'неизвестно';
  const date = new Date(unixSeconds * 1000);
  return Number.isNaN(date.getTime()) ? 'неизвестно' : formatDateTime(date.toISOString());
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} КБ`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} МБ`;
}

export function exifGroupLabel(group: ExifGroup): string {
  switch (group) {
    case 'image':
      return 'Изображение';
    case 'exif':
      return 'EXIF';
    case 'gps':
      return 'GPS';
    case 'xmp':
      return 'XMP';
    case 'iptc':
      return 'IPTC';
    case 'text':
      return 'Текстовые метаданные';
    case 'other':
      return 'Прочее';
  }
}
