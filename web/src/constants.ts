export const LENGTHS = [
  { id: 'short', label: 'Короткий', chars: 'до 600 знаков' },
  { id: 'medium', label: 'Средний', chars: '750–1000 знаков' },
  { id: 'long', label: 'Длинный', chars: '1100–1600 знаков' },
] as const;

export const DEFAULT_NEGATIVE_PROMPT =
  'text, letters, typography, watermark, logo, blurry, low quality, deformed, extra fingers';

export const IMAGE_IDEA_HINT =
  'Опишите главный объект, окружение, свет, палитру и настроение. Лучше всего работают горизонтальные композиции 16:9.';

export function lengthLabel(id: string): string {
  return LENGTHS.find((l) => l.id === id)?.label ?? id;
}

export function lengthChars(id: string): string {
  return LENGTHS.find((l) => l.id === id)?.chars ?? '';
}
