export const LENGTHS = [
  { id: 'short', label: 'Короткий', chars: 'до 600 знаков', range: [350, 600] },
  { id: 'medium', label: 'Средний', chars: '750–1000 знаков', range: [750, 1000] },
  { id: 'long', label: 'Длинный', chars: '1100–1600 знаков', range: [1100, 1600] },
] as const;

export type LengthId = (typeof LENGTHS)[number]['id'];
export const LENGTH_IDS = LENGTHS.map((l) => l.id) as [LengthId, ...LengthId[]];

export function lengthById(id: string) {
  return LENGTHS.find((l) => l.id === id) ?? LENGTHS[1];
}
