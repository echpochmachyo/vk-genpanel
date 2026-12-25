import zlib from 'node:zlib';

/**
 * Чтение и удаление метаданных изображения (EXIF, GPS, XMP, IPTC, текстовые
 * комментарии) без сторонних зависимостей. Поддерживаются JPEG, PNG и WebP
 * (для WebP — базово). Функции никогда не бросают на повреждённых данных:
 * максимум возвращают пустой/неполный отчёт или исходный буфер.
 */

export type ExifGroup = 'image' | 'exif' | 'gps' | 'xmp' | 'iptc' | 'text' | 'other';
export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'unknown';

export interface ExifField {
  group: ExifGroup;
  label: string;
  value: string;
}

export interface ExifReport {
  format: ImageFormat;
  mime: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  metadataBytes: number;
  hasMetadata: boolean;
  groups: ExifGroup[];
  fields: ExifField[];
}

export interface StripImageMetadataResult {
  buffer: Buffer;
  format: ImageFormat;
  changed: boolean;
  removedBytes: number;
}

const MIME_BY_FORMAT: Record<ImageFormat, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  unknown: 'application/octet-stream',
};

const GROUP_ORDER: ExifGroup[] = ['image', 'exif', 'gps', 'xmp', 'iptc', 'text', 'other'];

const MAX_FIELD_VALUE = 600;

function detectFormat(buffer: Buffer): ImageFormat {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return 'unknown';
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} КБ`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} МБ`;
}

function cleanValue(value: string): string {
  // Убираем управляющие символы, кроме обычных пробельных.
  const normalized = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length <= MAX_FIELD_VALUE) return normalized;
  return `${normalized.slice(0, MAX_FIELD_VALUE - 1).trimEnd()}…`;
}

function decodeText(bytes: Buffer): string {
  const utf8 = bytes.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  return bytes.toString('latin1');
}

function parseNumber(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/* ------------------------------------------------------------------ */
/* TIFF / EXIF                                                         */
/* ------------------------------------------------------------------ */

interface TiffValue {
  text?: string;
  numbers?: number[];
  rationals?: Array<[number, number]>;
  raw?: Buffer;
}

const TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
};

class TiffReader {
  private readonly le: boolean;

  constructor(
    private readonly data: Buffer,
    private readonly add: (group: ExifGroup, label: string, value: string) => void,
  ) {
    this.le = data.toString('latin1', 0, 2) === 'II';
  }

  private checkOffset(offset: number, size: number): boolean {
    return offset >= 0 && size >= 0 && offset + size <= this.data.length;
  }

  private u16(offset: number): number {
    return this.le ? this.data.readUInt16LE(offset) : this.data.readUInt16BE(offset);
  }

  private i16(offset: number): number {
    return this.le ? this.data.readInt16LE(offset) : this.data.readInt16BE(offset);
  }

  private u32(offset: number): number {
    return this.le ? this.data.readUInt32LE(offset) : this.data.readUInt32BE(offset);
  }

  private i32(offset: number): number {
    return this.le ? this.data.readInt32LE(offset) : this.data.readInt32BE(offset);
  }

  parse(): void {
    if (this.data.length < 8) return;
    const order = this.data.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') return;
    if (this.u16(2) !== 42) return;
    const ifd0Offset = this.u32(4);
    if (!this.checkOffset(ifd0Offset, 2)) return;
    try {
      this.parseIfd(ifd0Offset, 'exif', 0);
    } catch {
      // Повреждённый TIFF — оставляем то, что успели собрать.
    }
  }

  private parseIfd(offset: number, group: ExifGroup, depth: number): void {
    if (depth > 4 || !this.checkOffset(offset, 2)) return;
    const count = this.u16(offset);
    if (count <= 0 || count > 512) return;
    const tableStart = offset + 2;
    const entries: Array<{ tag: number; type: number; count: number; entryOffset: number }> = [];

    for (let i = 0; i < count; i++) {
      const entryOffset = tableStart + i * 12;
      if (!this.checkOffset(entryOffset, 12)) break;
      entries.push({
        tag: this.u16(entryOffset),
        type: this.u16(entryOffset + 2),
        count: this.u32(entryOffset + 4),
        entryOffset,
      });
    }

    const gpsValues = new Map<number, TiffValue>();

    for (const entry of entries) {
      const value = this.readValue(entry.type, entry.count, entry.entryOffset + 8);
      if (!value) continue;

      if (group === 'exif' && entry.tag === 0x8769 && value.numbers?.length) {
        this.parseIfd(value.numbers[0]!, 'exif', depth + 1);
        continue;
      }
      if (group === 'exif' && entry.tag === 0x8825 && value.numbers?.length) {
        this.parseIfd(value.numbers[0]!, 'gps', depth + 1);
        continue;
      }

      if (group === 'gps') {
        gpsValues.set(entry.tag, value);
        continue;
      }

      const label = EXIF_LABELS[entry.tag];
      if (!label) continue;
      const formatted = formatExifValue(entry.tag, value);
      if (formatted) this.add('exif', label, formatted);
    }

    if (group === 'gps' && gpsValues.size > 0) {
      emitGpsFields(gpsValues, this.add);
    }
  }

  private readValue(type: number, count: number, valueOffsetField: number): TiffValue | null {
    const unit = TYPE_SIZES[type];
    if (!unit || count <= 0 || count > 100_000) return null;
    const total = unit * count;
    if (total > 4 * 1024 * 1024) return null;

    let dataOffset: number;
    if (total <= 4) {
      dataOffset = valueOffsetField;
    } else {
      dataOffset = this.u32(valueOffsetField);
      if (!this.checkOffset(dataOffset, total)) return null;
    }
    if (!this.checkOffset(dataOffset, total)) return null;

    if (type === 2) {
      const text = this.data.toString('latin1', dataOffset, dataOffset + total).replace(/\u0000.*$/s, '');
      return { text: decodeText(Buffer.from(text, 'latin1')) };
    }

    if (type === 1 || type === 7) {
      const raw = this.data.subarray(dataOffset, dataOffset + total);
      const numbers: number[] = [];
      for (let i = 0; i < total; i++) numbers.push(raw[i]!);
      if (type === 7) {
        // ExifVersion, ComponentsConfiguration и т.п. — часто печатный ASCII.
        const ascii = raw.toString('latin1').replace(/\u0000+$/g, '');
        if (/^[\x20-\x7e]+$/.test(ascii) && total <= 16) {
          return { text: ascii, numbers, raw };
        }
      }
      return { numbers, raw };
    }

    const numbers: number[] = [];
    const rationals: Array<[number, number]> = [];
    for (let i = 0; i < count; i++) {
      const at = dataOffset + i * unit;
      switch (type) {
        case 3:
          numbers.push(this.u16(at));
          break;
        case 4:
          numbers.push(this.u32(at));
          break;
        case 6:
          numbers.push(this.data.readInt8(at));
          break;
        case 8:
          numbers.push(this.i16(at));
          break;
        case 9:
          numbers.push(this.i32(at));
          break;
        case 5:
          rationals.push([this.u32(at), this.u32(at + 4)]);
          break;
        case 10:
          rationals.push([this.i32(at), this.i32(at + 4)]);
          break;
        case 11: {
          const v = this.le ? this.data.readFloatLE(at) : this.data.readFloatBE(at);
          numbers.push(Number.isFinite(v) ? v : 0);
          break;
        }
        case 12: {
          const v = this.le ? this.data.readDoubleLE(at) : this.data.readDoubleBE(at);
          numbers.push(Number.isFinite(v) ? v : 0);
          break;
        }
        default:
          break;
      }
    }
    if (rationals.length > 0) {
      numbers.push(...rationals.map(([n, d]) => (d === 0 ? 0 : n / d)));
    }
    return { numbers, rationals: rationals.length > 0 ? rationals : undefined };
  }
}

const EXIF_LABELS: Record<number, string> = {
  0x010e: 'Описание изображения',
  0x010f: 'Производитель',
  0x0110: 'Модель камеры',
  0x0112: 'Ориентация',
  0x011a: 'Разрешение по X',
  0x011b: 'Разрешение по Y',
  0x0128: 'Единица разрешения',
  0x0131: 'Программа',
  0x0132: 'Дата изменения',
  0x013b: 'Автор',
  0x8298: 'Авторские права',
  0x829a: 'Выдержка',
  0x829d: 'Диафрагма',
  0x8822: 'Режим съёмки',
  0x8827: 'ISO',
  0x9000: 'Версия EXIF',
  0x9003: 'Дата съёмки',
  0x9004: 'Дата оцифровки',
  0x9201: 'Выдержка (APEX)',
  0x9202: 'Диафрагма (APEX)',
  0x9204: 'Экспокоррекция',
  0x9207: 'Режим замера',
  0x9209: 'Вспышка',
  0x920a: 'Фокусное расстояние',
  0x9286: 'Комментарий пользователя',
  0xa001: 'Цветовое пространство',
  0xa002: 'Ширина (EXIF)',
  0xa003: 'Высота (EXIF)',
  0xa402: 'Режим экспозиции',
  0xa403: 'Баланс белого',
  0xa405: 'Фокусное расстояние (35 мм)',
  0xa433: 'Производитель объектива',
  0xa434: 'Модель объектива',
};

const ORIENTATION_LABELS: Record<number, string> = {
  1: '1 — обычная',
  2: '2 — отражена по горизонтали',
  3: '3 — повёрнута на 180°',
  4: '4 — отражена по вертикали',
  5: '5 — повёрнута на 90° и отражена',
  6: '6 — повёрнута на 90°',
  7: '7 — повёрнута на 270° и отражена',
  8: '8 — повёрнута на 270°',
};

const FLASH_LABELS: Record<number, string> = {
  0x00: 'не сработала',
  0x01: 'сработала',
  0x05: 'сработала (импульс не обнаружен)',
  0x07: 'сработала (импульс обнаружен)',
  0x09: 'сработала, принудительно',
  0x0d: 'сработала, принудительно (импульс не обнаружен)',
  0x0f: 'сработала, принудительно (импульс обнаружен)',
  0x10: 'отключена',
  0x14: 'отключена, принудительно',
  0x18: 'не сработала, авто',
  0x19: 'сработала, авто',
  0x1d: 'сработала, авто (импульс не обнаружен)',
  0x1f: 'сработала, авто (импульс обнаружен)',
  0x20: 'режим без вспышки',
  0x30: 'авто',
  0x41: 'сработала, режим красных глаз',
  0x45: 'сработала, режим красных глаз (импульс не обнаружен)',
  0x47: 'сработала, режим красных глаз (импульс обнаружен)',
  0x49: 'сработала, авто, красные глаза',
  0x4d: 'сработала, авто, красные глаза (импульс не обнаружен)',
  0x4f: 'сработала, авто, красные глаза (импульс обнаружен)',
  0x59: 'сработала, режим медленной синхронизации',
};

const EXPOSURE_PROGRAM_LABELS: Record<number, string> = {
  0: 'не определён',
  1: 'ручной',
  2: 'обычная программа',
  3: 'приоритет диафрагмы',
  4: 'приоритет выдержки',
  5: 'творческая программа',
  6: 'спортивная программа',
  7: 'портретный режим',
  8: 'пейзажный режим',
};

const METERING_MODE_LABELS: Record<number, string> = {
  0: 'неизвестно',
  1: 'средневзвешенный',
  2: 'центрально-взвешенный',
  3: 'точечный',
  4: 'многозонный',
  5: 'матричный',
  6: 'частичный',
  255: 'другое',
};

function rationalToNumber(value: TiffValue, index = 0): number | null {
  if (value.rationals && value.rationals[index]) {
    const [n, d] = value.rationals[index]!;
    return d === 0 ? null : n / d;
  }
  if (value.numbers && value.numbers[index] !== undefined) return value.numbers[index]!;
  return null;
}

function formatDecimal(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '';
  const fixed = value.toFixed(digits);
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

function formatExifValue(tag: number, value: TiffValue): string {
  const first = value.numbers?.[0];

  switch (tag) {
    case 0x0112: {
      if (first === undefined) return '';
      return ORIENTATION_LABELS[first] ?? String(first);
    }
    case 0x011a:
    case 0x011b: {
      const n = rationalToNumber(value);
      return n === null ? '' : formatDecimal(n, 2);
    }
    case 0x0128: {
      if (first === 2) return 'дюймы';
      if (first === 3) return 'сантиметры';
      return first === undefined ? '' : String(first);
    }
    case 0x829a: {
      if (value.rationals?.[0]) {
        const [n, d] = value.rationals[0];
        if (d === 0) return '';
        if (n === 1) return `1/${d} с`;
        const seconds = n / d;
        if (seconds < 1) return `1/${formatDecimal(d / n, 1)} с`;
        return `${formatDecimal(seconds, 2)} с`;
      }
      const n = rationalToNumber(value);
      return n === null ? '' : `${formatDecimal(n, 3)} с`;
    }
    case 0x829d: {
      const n = rationalToNumber(value);
      return n === null ? '' : `f/${formatDecimal(n, 1)}`;
    }
    case 0x9209: {
      if (first === undefined) return value.text ?? '';
      return FLASH_LABELS[first] ?? (first & 1 ? 'сработала' : 'не сработала');
    }
    case 0x920a: {
      const n = rationalToNumber(value);
      return n === null ? '' : `${formatDecimal(n, 1)} мм`;
    }
    case 0x9204: {
      if (value.rationals?.[0]) {
        const [n, d] = value.rationals[0];
        const v = d === 0 ? 0 : n / d;
        return `${v > 0 ? '+' : ''}${formatDecimal(v, 2)} EV`;
      }
      const n = rationalToNumber(value);
      return n === null ? '' : `${n > 0 ? '+' : ''}${formatDecimal(n, 2)} EV`;
    }
    case 0x8822: {
      if (first === undefined) return '';
      return EXPOSURE_PROGRAM_LABELS[first] ?? String(first);
    }
    case 0x9207: {
      if (first === undefined) return '';
      return METERING_MODE_LABELS[first] ?? String(first);
    }
    case 0xa001: {
      if (first === 1) return 'sRGB';
      if (first === 0xffff) return 'не калибровано';
      return first === undefined ? '' : String(first);
    }
    case 0xa403: {
      if (first === 0) return 'авто';
      if (first === 1) return 'ручной';
      return first === undefined ? '' : String(first);
    }
    case 0xa405: {
      return first === undefined ? '' : `${first} мм`;
    }
    case 0xa402: {
      if (first === 0) return 'авто';
      if (first === 1) return 'ручной';
      if (first === 2) return 'брекетинг';
      return first === undefined ? '' : String(first);
    }
    case 0x9286: {
      const raw = value.raw;
      if (!raw) return value.text ?? '';
      // Первые 8 байт — код набора символов (ASCII\0\0\0, UNICODE\0, JIS\0...).
      let text = raw.subarray(8).toString('utf8');
      if (text.includes('\uFFFD')) text = raw.subarray(8).toString('latin1');
      return text.replace(/\u0000+$/g, '').trim();
    }
    default:
      break;
  }

  if (value.text !== undefined) return value.text;
  if (value.rationals && value.rationals.length > 0) {
    return value.rationals.map(([n, d]) => (d === 0 ? `${n}/0` : formatDecimal(n / d, 4))).join(', ');
  }
  if (value.numbers && value.numbers.length > 0) {
    return value.numbers.map((n) => formatDecimal(n, 4)).join(', ');
  }
  return '';
}

function emitGpsFields(values: Map<number, TiffValue>, add: (group: ExifGroup, label: string, value: string) => void): void {
  const latRef = values.get(0x0001)?.text?.trim().toUpperCase() || '';
  const lonRef = values.get(0x0003)?.text?.trim().toUpperCase() || '';

  const dmsToDecimal = (v: TiffValue | undefined): number | null => {
    if (!v?.rationals || v.rationals.length < 3) {
      if (v?.numbers && v.numbers.length >= 3) {
        const [d = 0, m = 0, s = 0] = v.numbers;
        return d + m / 60 + s / 3600;
      }
      return null;
    }
    const parts = v.rationals.slice(0, 3).map(([n, d]) => (d === 0 ? 0 : n / d));
    return parts[0]! + parts[1]! / 60 + parts[2]! / 3600;
  };

  const lat = dmsToDecimal(values.get(0x0002));
  if (lat !== null) {
    const sign = latRef === 'S' ? 'ю. ш.' : latRef === 'N' ? 'с. ш.' : '';
    add('gps', 'Широта', `${lat.toFixed(6)}°${sign ? ` ${sign}` : ''}`);
  }
  const lon = dmsToDecimal(values.get(0x0004));
  if (lon !== null) {
    const sign = lonRef === 'W' ? 'з. д.' : lonRef === 'E' ? 'в. д.' : '';
    add('gps', 'Долгота', `${lon.toFixed(6)}°${sign ? ` ${sign}` : ''}`);
  }

  const alt = rationalToNumber(values.get(0x0006) ?? {});
  if (alt !== null) {
    const below = values.get(0x0005)?.numbers?.[0] === 1;
    add('gps', 'Высота', `${formatDecimal(below ? -alt : alt, 1)} м`);
  }

  const dateStamp = values.get(0x001d)?.text?.trim();
  if (dateStamp) add('gps', 'Дата (GPS)', dateStamp);

  const timeStamp = values.get(0x0007)?.rationals;
  if (timeStamp && timeStamp.length >= 3) {
    const [h = 0, m = 0, s = 0] = timeStamp.map(([n, d]) => (d === 0 ? 0 : n / d));
    const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
    add('gps', 'Время (GPS)', `${pad(h)}:${pad(m)}:${pad(s)} UTC`);
  }
}

function parseTiffFields(data: Buffer): ExifField[] {
  const fields: ExifField[] = [];
  try {
    const reader = new TiffReader(data, (group, label, value) => {
      fields.push({ group, label, value });
    });
    reader.parse();
  } catch {
    // Повреждённый TIFF — возвращаем собранное.
  }
  return fields;
}

/* ------------------------------------------------------------------ */
/* XMP                                                                 */
/* ------------------------------------------------------------------ */

const XMP_LABELS: Record<string, string> = {
  title: 'Заголовок',
  description: 'Описание',
  creator: 'Автор',
  subject: 'Ключевые слова',
  rights: 'Авторские права',
  CreatorTool: 'Программа (XMP)',
  CreateDate: 'Дата создания (XMP)',
  ModifyDate: 'Дата изменения (XMP)',
  MetadataDate: 'Дата метаданных (XMP)',
  DateTimeOriginal: 'Дата съёмки (XMP)',
  Rating: 'Оценка',
  Label: 'Метка',
  Nickname: 'Псевдоним',
  Marked: 'Права защищены',
  WebStatement: 'Ссылка на права',
  UsageTerms: 'Условия использования',
  City: 'Город',
  Country: 'Страна',
  AuthorsPosition: 'Должность автора',
  CaptionWriter: 'Автор подписи',
  Credit: 'Источник (XMP)',
  Source: 'Источник (XMP)',
  Headline: 'Подзаголовок (XMP)',
  Instructions: 'Инструкции',
  TransmissionReference: 'Номер передачи',
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(parseNumber(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCodePoint(Number.parseInt(code, 16) || 32))
    .replace(/&amp;/g, '&');
}

function parseXmpFields(xml: string): ExifField[] {
  const fields: ExifField[] = [];
  const push = (label: string, value: string) => {
    const clean = cleanValue(value);
    if (clean && !fields.some((f) => f.label === label && f.value === clean)) {
      fields.push({ group: 'xmp', label, value: clean });
    }
  };

  try {
    // Атрибуты вида xmp:CreatorTool="..." / xmp:CreateDate="..."
    const attrRe = /([a-zA-Z][\w.-]*):([a-zA-Z][\w.-]*)\s*=\s*"([^"]{1,500})"/g;
    let match: RegExpExecArray | null;
    while ((match = attrRe.exec(xml)) !== null) {
      const prefix = match[1]!;
      const local = match[2]!;
      const label = XMP_LABELS[local];
      if (!label) continue;
      if (prefix === 'xmlns' || prefix === 'rdf') continue;
      push(label, decodeXmlEntities(match[3]!));
    }

    // Простые элементы <dc:description>текст</dc:description>.
    const elemRe = /<([a-zA-Z][\w.-]*):([a-zA-Z][\w.-]*)(?:\s[^>]*)?>([^<]{1,600})<\/\1:\2>/g;
    while ((match = elemRe.exec(xml)) !== null) {
      const local = match[2]!;
      const label = XMP_LABELS[local];
      if (!label) continue;
      push(label, decodeXmlEntities(match[3]!));
    }

    // Значения внутри RDF-контейнеров: <rdf:li>...</rdf:li>.
    const liRe = /<rdf:li(?:\s[^>]*)?>([^<]{1,400})<\/rdf:li>/g;
    let liCount = 0;
    while ((match = liRe.exec(xml)) !== null && liCount < 8) {
      const text = cleanValue(decodeXmlEntities(match[1]!));
      if (!text) continue;
      liCount += 1;
      push(liCount === 1 ? 'Значение XMP' : `Значение XMP ${liCount}`, text);
    }
  } catch {
    // Некорректный XML — игнорируем.
  }
  return fields;
}

/* ------------------------------------------------------------------ */
/* IPTC / Photoshop APP13                                              */
/* ------------------------------------------------------------------ */

const IPTC_LABELS: Record<string, string> = {
  '2:5': 'Заголовок (IPTC)',
  '2:10': 'Важность',
  '2:15': 'Категория',
  '2:20': 'Дополнение к категории',
  '2:25': 'Ключевые слова',
  '2:40': 'Специальные инструкции',
  '2:55': 'Дата создания (IPTC)',
  '2:60': 'Время создания (IPTC)',
  '2:80': 'Автор (IPTC)',
  '2:85': 'Должность автора (IPTC)',
  '2:90': 'Город (IPTC)',
  '2:95': 'Регион (IPTC)',
  '2:101': 'Страна (IPTC)',
  '2:103': 'Оригинальная передача',
  '2:105': 'Подзаголовок (IPTC)',
  '2:110': 'Источник (IPTC)',
  '2:115': 'Название источника',
  '2:116': 'Авторские права (IPTC)',
  '2:118': 'Контакт (IPTC)',
  '2:120': 'Описание (IPTC)',
  '2:122': 'Редактор (IPTC)',
};

function parseIptcStream(data: Buffer): ExifField[] {
  const fields: ExifField[] = [];
  let pos = 0;
  let guard = 0;
  while (pos + 5 <= data.length && guard < 256) {
    guard += 1;
    if (data[pos] !== 0x1c) break;
    const record = data[pos + 1]!;
    const dataset = data[pos + 2]!;
    let length = data.readUInt16BE(pos + 3);
    let header = 5;
    if (length & 0x8000) {
      const extLen = length & 0x7fff;
      if (extLen !== 4 || pos + 9 > data.length) break;
      length = data.readUInt32BE(pos + 5);
      header = 9;
    }
    const start = pos + header;
    const end = start + length;
    if (end > data.length) break;
    const raw = data.subarray(start, end);
    const key = `${record}:${dataset}`;
    const label = IPTC_LABELS[key];
    if (label) {
      const text = cleanValue(decodeText(raw));
      if (text) {
        if (key === '2:25') {
          // Ключевые слова могут идти несколькими датасетами — объединяем.
          const existing = fields.find((f) => f.group === 'iptc' && f.label === label);
          if (existing) existing.value = `${existing.value}, ${text}`.slice(0, MAX_FIELD_VALUE);
          else fields.push({ group: 'iptc', label, value: text });
        } else {
          fields.push({ group: 'iptc', label, value: text });
        }
      }
    }
    pos = end;
  }
  return fields;
}

function parsePhotoshopResources(data: Buffer): ExifField[] {
  const fields: ExifField[] = [];
  let pos = 0;
  // Заголовок «Photoshop 3.0\0» (14 байт).
  if (data.length < 14 || data.toString('latin1', 0, 14) !== 'Photoshop 3.0\u0000') return fields;
  pos = 14;
  let guard = 0;
  while (pos + 12 <= data.length && guard < 512) {
    guard += 1;
    if (data.toString('latin1', pos, pos + 4) !== '8BIM') break;
    const resourceId = data.readUInt16BE(pos + 4);
    pos += 6;
    const nameLen = data[pos] ?? 0;
    // Pascal-строка с именем и паддингом до чётного числа байт (включая байт длины).
    const nameTotal = nameLen + 1;
    pos += nameTotal + (nameTotal % 2);
    if (pos + 4 > data.length) break;
    const size = data.readUInt32BE(pos);
    pos += 4;
    const end = pos + size;
    if (end > data.length) break;
    if (resourceId === 0x0404) {
      fields.push(...parseIptcStream(data.subarray(pos, end)));
    }
    pos = end + (size % 2);
  }
  return fields;
}

/* ------------------------------------------------------------------ */
/* JPEG                                                                */
/* ------------------------------------------------------------------ */

interface JpegSegment {
  marker: number;
  start: number;
  end: number;
  dataStart: number;
  dataEnd: number;
}

interface JpegInfo {
  segments: JpegSegment[];
  tailStart: number;
  width: number | null;
  height: number | null;
}

function isSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function parseJpeg(buffer: Buffer): JpegInfo | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  const segments: JpegSegment[] = [];
  let width: number | null = null;
  let height: number | null = null;
  let pos = 2;

  while (pos < buffer.length) {
    if (buffer[pos] !== 0xff) {
      // Между сегментами не должно быть мусора — прекращаем разбор.
      break;
    }
    while (pos < buffer.length && buffer[pos] === 0xff) pos += 1;
    if (pos >= buffer.length) break;
    const marker = buffer[pos]!;
    const markerStart = pos - 1;
    pos += 1;

    if (marker === 0xd9 || marker === 0xda) {
      // EOI или начало сжатых данных (SOS) — хвост копируем как есть.
      return { segments, tailStart: markerStart, width, height };
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue; // самостоятельные маркеры без длины
    }
    if (pos + 2 > buffer.length) break;
    const segLen = buffer.readUInt16BE(pos);
    if (segLen < 2) break;
    const segEnd = pos + segLen;
    if (segEnd > buffer.length) {
      segments.push({ marker, start: markerStart, end: buffer.length, dataStart: pos + 2, dataEnd: buffer.length });
      break;
    }
    const dataStart = pos + 2;
    const dataEnd = segEnd;
    segments.push({ marker, start: markerStart, end: segEnd, dataStart, dataEnd });

    if (isSofMarker(marker) && dataEnd - dataStart >= 5) {
      height = buffer.readUInt16BE(dataStart + 1);
      width = buffer.readUInt16BE(dataStart + 3);
    }
    pos = segEnd;
  }

  return { segments, tailStart: pos, width, height };
}

function isJpegMetadataSegment(buffer: Buffer, segment: JpegSegment): boolean {
  if (segment.marker === 0xfe) return true; // COM
  if (segment.marker === 0xe1) return true; // APP1: EXIF / XMP
  if (segment.marker === 0xed) return true; // APP13: Photoshop / IPTC
  return false;
}

function parseJpegMetadata(buffer: Buffer, info: JpegInfo): { fields: ExifField[]; metadataBytes: number } {
  const fields: ExifField[] = [];
  let metadataBytes = 0;

  for (const segment of info.segments) {
    if (!isJpegMetadataSegment(buffer, segment)) continue;
    metadataBytes += segment.end - segment.start;
    const data = buffer.subarray(segment.dataStart, segment.dataEnd);

    try {
      if (segment.marker === 0xfe) {
        const text = cleanValue(decodeText(data));
        if (text) fields.push({ group: 'other', label: 'Комментарий', value: text });
      } else if (segment.marker === 0xe1) {
        if (data.length > 6 && data.toString('latin1', 0, 6) === 'Exif\u0000\u0000') {
          const exifFields = parseTiffFields(data.subarray(6));
          fields.push(...exifFields);
          if (exifFields.length === 0) {
            fields.push({ group: 'exif', label: 'EXIF-данные', value: `${formatBytes(data.length - 6)} (теги не распознаны)` });
          }
        } else if (data.toString('latin1', 0, 29) === 'http://ns.adobe.com/xap/1.0/\u0000') {
          const xmpFields = parseXmpFields(data.subarray(29).toString('utf8'));
          if (xmpFields.length === 0) {
            fields.push({ group: 'xmp', label: 'XMP-пакет', value: `${formatBytes(data.length - 29)} (поля не распознаны)` });
          } else {
            fields.push(...xmpFields);
          }
        } else {
          fields.push({ group: 'other', label: 'Сегмент APP1', value: formatBytes(data.length) });
        }
      } else if (segment.marker === 0xed) {
        const iptcFields = parsePhotoshopResources(data);
        if (iptcFields.length > 0) {
          fields.push(...iptcFields);
        } else {
          fields.push({ group: 'iptc', label: 'IPTC / Photoshop', value: `${formatBytes(data.length)} (поля не распознаны)` });
        }
      }
    } catch {
      fields.push({ group: 'other', label: 'Сегмент метаданных', value: formatBytes(data.length) });
    }
  }

  return { fields, metadataBytes };
}

function stripJpeg(buffer: Buffer, info: JpegInfo): StripImageMetadataResult {
  const parts: Buffer[] = [buffer.subarray(0, 2)];
  let removedBytes = 0;
  for (const segment of info.segments) {
    if (isJpegMetadataSegment(buffer, segment)) {
      removedBytes += segment.end - segment.start;
      continue;
    }
    parts.push(buffer.subarray(segment.start, segment.end));
  }
  const tailStart = Math.min(Math.max(info.tailStart, 2), buffer.length);
  parts.push(buffer.subarray(tailStart));
  if (removedBytes === 0) {
    return { buffer, format: 'jpeg', changed: false, removedBytes: 0 };
  }
  return { buffer: Buffer.concat(parts), format: 'jpeg', changed: true, removedBytes };
}

/* ------------------------------------------------------------------ */
/* PNG                                                                 */
/* ------------------------------------------------------------------ */

interface PngChunk {
  type: string;
  start: number;
  dataStart: number;
  dataEnd: number;
  end: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_TEXT_TYPES = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function parsePngChunks(buffer: Buffer): PngChunk[] | null {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunks: PngChunk[] = [];
  let pos = 8;
  while (pos + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('latin1', pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    const end = dataEnd + 4;
    if (end > buffer.length) break;
    chunks.push({ type, start: pos, dataStart, dataEnd, end });
    pos = end;
    if (type === 'IEND') break;
  }
  return chunks;
}

const PNG_TEXT_LABELS: Record<string, string> = {
  software: 'Программа',
  description: 'Описание',
  comment: 'Комментарий',
  author: 'Автор',
  title: 'Заголовок',
  copyright: 'Авторские права',
  'creation time': 'Время создания',
  disclaimer: 'Примечание',
  warning: 'Предупреждение',
  source: 'Источник',
};

function pngTextLabel(keyword: string): string {
  return PNG_TEXT_LABELS[keyword.trim().toLowerCase()] ?? keyword.trim();
}

function parsePngTextChunk(type: string, data: Buffer): ExifField | null {
  try {
    if (type === 'tEXt') {
      const zero = data.indexOf(0);
      if (zero < 0) return null;
      const keyword = data.toString('latin1', 0, zero);
      const value = cleanValue(decodeText(data.subarray(zero + 1)));
      if (!keyword.trim() || !value) return null;
      return { group: 'text', label: pngTextLabel(keyword), value };
    }
    if (type === 'zTXt') {
      const zero = data.indexOf(0);
      if (zero < 0 || zero + 2 > data.length) return null;
      const keyword = data.toString('latin1', 0, zero);
      const compressed = data.subarray(zero + 2);
      const inflated = zlib.inflateSync(compressed);
      const value = cleanValue(decodeText(inflated));
      if (!keyword.trim() || !value) return null;
      return { group: 'text', label: pngTextLabel(keyword), value };
    }
    if (type === 'iTXt') {
      const zero = data.indexOf(0);
      if (zero < 0 || zero + 3 > data.length) return null;
      const keyword = data.toString('latin1', 0, zero);
      const compFlag = data[zero + 1] ?? 0;
      let pos = zero + 3;
      // languageTag\0
      const langEnd = data.indexOf(0, pos);
      if (langEnd < 0) return null;
      pos = langEnd + 1;
      // translatedKeyword\0
      const transEnd = data.indexOf(0, pos);
      if (transEnd < 0) return null;
      pos = transEnd + 1;
      const payload = data.subarray(pos);
      const bytes = compFlag === 1 ? zlib.inflateSync(payload) : payload;
      const value = cleanValue(decodeText(bytes));
      if (!keyword.trim() || !value) return null;
      return { group: 'text', label: pngTextLabel(keyword), value };
    }
    return null;
  } catch {
    return null;
  }
}

function parsePngMetadata(buffer: Buffer, chunks: PngChunk[]): { fields: ExifField[]; metadataBytes: number; width: number | null; height: number | null } {
  const fields: ExifField[] = [];
  let metadataBytes = 0;
  let width: number | null = null;
  let height: number | null = null;

  for (const chunk of chunks) {
    const data = buffer.subarray(chunk.dataStart, chunk.dataEnd);
    if (chunk.type === 'IHDR' && data.length >= 8) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      continue;
    }
    if (!PNG_TEXT_TYPES.has(chunk.type)) continue;
    metadataBytes += chunk.end - chunk.start;

    try {
      if (chunk.type === 'tIME' && data.length >= 7) {
        const year = data.readUInt16BE(0);
        const pad = (n: number) => String(n).padStart(2, '0');
        fields.push({
          group: 'other',
          label: 'Время изменения (PNG)',
          value: `${year}-${pad(data[2]!)}-${pad(data[3]!)} ${pad(data[4]!)}:${pad(data[5]!)}:${pad(data[6]!)} UTC`,
        });
      } else if (chunk.type === 'eXIf') {
        let tiff = data;
        if (tiff.length > 6 && tiff.toString('latin1', 0, 6) === 'Exif\u0000\u0000') tiff = tiff.subarray(6);
        const exifFields = parseTiffFields(tiff);
        if (exifFields.length > 0) fields.push(...exifFields);
        else fields.push({ group: 'exif', label: 'EXIF-данные', value: `${formatBytes(data.length)} (теги не распознаны)` });
      } else {
        const field = parsePngTextChunk(chunk.type, data);
        if (field) fields.push(field);
        else fields.push({ group: 'text', label: `Чанк ${chunk.type}`, value: `${formatBytes(data.length)} (не удалось разобрать)` });
      }
    } catch {
      fields.push({ group: 'other', label: `Чанк ${chunk.type}`, value: formatBytes(data.length) });
    }
  }

  return { fields, metadataBytes, width, height };
}

function stripPng(buffer: Buffer, chunks: PngChunk[]): StripImageMetadataResult {
  const parts: Buffer[] = [buffer.subarray(0, 8)];
  let removedBytes = 0;
  let lastEnd = 8;
  for (const chunk of chunks) {
    lastEnd = chunk.end;
    if (PNG_TEXT_TYPES.has(chunk.type)) {
      removedBytes += chunk.end - chunk.start;
      continue;
    }
    parts.push(buffer.subarray(chunk.start, chunk.end));
  }
  if (lastEnd < buffer.length) parts.push(buffer.subarray(lastEnd));
  if (removedBytes === 0) return { buffer, format: 'png', changed: false, removedBytes: 0 };
  return { buffer: Buffer.concat(parts), format: 'png', changed: true, removedBytes };
}

/* ------------------------------------------------------------------ */
/* WebP                                                                */
/* ------------------------------------------------------------------ */

interface WebpChunk {
  fourcc: string;
  start: number;
  dataStart: number;
  dataEnd: number;
  end: number;
  paddedEnd: number;
}

function parseWebpChunks(buffer: Buffer): WebpChunk[] | null {
  if (buffer.length < 12) return null;
  if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
  const riffEnd = Math.min(buffer.length, 8 + buffer.readUInt32LE(4));
  const chunks: WebpChunk[] = [];
  let pos = 12;
  while (pos + 8 <= riffEnd) {
    const fourcc = buffer.toString('latin1', pos, pos + 4);
    const size = buffer.readUInt32LE(pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > riffEnd) break;
    const paddedEnd = Math.min(riffEnd, dataEnd + (size % 2));
    chunks.push({ fourcc, start: pos, dataStart, dataEnd, end: dataEnd, paddedEnd });
    pos = paddedEnd;
  }
  return chunks;
}

function parseWebpDimensions(buffer: Buffer, chunks: WebpChunk[]): { width: number | null; height: number | null } {
  for (const chunk of chunks) {
    const data = buffer.subarray(chunk.dataStart, chunk.dataEnd);
    if (chunk.fourcc === 'VP8X' && data.length >= 10) {
      const width = 1 + data.readUIntLE(4, 3);
      const height = 1 + data.readUIntLE(7, 3);
      return { width, height };
    }
    if (chunk.fourcc === 'VP8L' && data.length >= 5 && data[0] === 0x2f) {
      const bits = data.readUInt32LE(1);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk.fourcc === 'VP8 ' && data.length >= 10) {
      if (data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
        return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
      }
    }
  }
  return { width: null, height: null };
}

function isWebpMetadataChunk(fourcc: string): boolean {
  return fourcc === 'EXIF' || fourcc === 'XMP ';
}

function parseWebpMetadata(buffer: Buffer, chunks: WebpChunk[]): { fields: ExifField[]; metadataBytes: number } {
  const fields: ExifField[] = [];
  let metadataBytes = 0;
  for (const chunk of chunks) {
    if (!isWebpMetadataChunk(chunk.fourcc)) continue;
    metadataBytes += chunk.paddedEnd - chunk.start;
    const data = buffer.subarray(chunk.dataStart, chunk.dataEnd);
    try {
      if (chunk.fourcc === 'EXIF') {
        let tiff = data;
        if (tiff.length > 6 && tiff.toString('latin1', 0, 6) === 'Exif\u0000\u0000') tiff = tiff.subarray(6);
        const exifFields = parseTiffFields(tiff);
        if (exifFields.length > 0) fields.push(...exifFields);
        else fields.push({ group: 'exif', label: 'EXIF-данные', value: `${formatBytes(data.length)} (теги не распознаны)` });
      } else {
        const xmpFields = parseXmpFields(data.toString('utf8'));
        if (xmpFields.length > 0) fields.push(...xmpFields);
        else fields.push({ group: 'xmp', label: 'XMP-пакет', value: `${formatBytes(data.length)} (поля не распознаны)` });
      }
    } catch {
      fields.push({ group: 'other', label: chunk.fourcc === 'EXIF' ? 'EXIF-данные' : 'XMP-пакет', value: formatBytes(data.length) });
    }
  }
  return { fields, metadataBytes };
}

function stripWebp(buffer: Buffer, chunks: WebpChunk[]): StripImageMetadataResult {
  let removedBytes = 0;
  const bodyParts: Buffer[] = [];
  let bodyLength = 4; // 'WEBP'

  for (const chunk of chunks) {
    if (isWebpMetadataChunk(chunk.fourcc)) {
      removedBytes += chunk.paddedEnd - chunk.start;
      continue;
    }
    const raw = Buffer.from(buffer.subarray(chunk.start, chunk.paddedEnd));
    if (chunk.fourcc === 'VP8X' && raw.length > 8) {
      // Сбрасываем флаги наличия EXIF (0x08) и XMP (0x04).
      raw[8] = raw[8]! & ~(0x08 | 0x04);
    }
    bodyParts.push(raw);
    bodyLength += raw.length;
  }

  if (removedBytes === 0) return { buffer, format: 'webp', changed: false, removedBytes: 0 };
  return {
    buffer: buildRiff(bodyParts, bodyLength),
    format: 'webp',
    changed: true,
    removedBytes,
  };
}

function buildRiff(bodyParts: Buffer[], bodyLength: number): Buffer {
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(bodyLength, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, ...bodyParts]);
}

/* ------------------------------------------------------------------ */
/* Публичный API                                                       */
/* ------------------------------------------------------------------ */

function collectGroups(fields: ExifField[]): ExifGroup[] {
  const present = new Set(fields.map((field) => field.group));
  return GROUP_ORDER.filter((group) => present.has(group));
}

export function inspectImageMetadata(buffer: Buffer): ExifReport {
  const format = detectFormat(buffer);
  const base: ExifReport = {
    format,
    mime: MIME_BY_FORMAT[format],
    width: null,
    height: null,
    sizeBytes: buffer.length,
    metadataBytes: 0,
    hasMetadata: false,
    groups: [],
    fields: [],
  };

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return base;

  try {
    const fields: ExifField[] = [];
    let width: number | null = null;
    let height: number | null = null;
    let metadataBytes = 0;

    if (format === 'jpeg') {
      const info = parseJpeg(buffer);
      if (info) {
        width = info.width;
        height = info.height;
        const parsed = parseJpegMetadata(buffer, info);
        fields.push(...parsed.fields);
        metadataBytes = parsed.metadataBytes;
      }
    } else if (format === 'png') {
      const chunks = parsePngChunks(buffer);
      if (chunks) {
        const parsed = parsePngMetadata(buffer, chunks);
        fields.push(...parsed.fields);
        metadataBytes = parsed.metadataBytes;
        width = parsed.width;
        height = parsed.height;
      }
    } else if (format === 'webp') {
      const chunks = parseWebpChunks(buffer);
      if (chunks) {
        const dims = parseWebpDimensions(buffer, chunks);
        width = dims.width;
        height = dims.height;
        const parsed = parseWebpMetadata(buffer, chunks);
        fields.push(...parsed.fields);
        metadataBytes = parsed.metadataBytes;
      }
    }

    // Приводим значения к безопасному виду и убираем пустые.
    const cleanFields: ExifField[] = [];
    for (const field of fields) {
      const label = cleanValue(field.label);
      const value = cleanValue(field.value);
      if (!label || !value) continue;
      if (cleanFields.some((f) => f.group === field.group && f.label === label && f.value === value)) continue;
      cleanFields.push({ group: field.group, label, value });
    }

    const imageFields: ExifField[] = [];
    const formatName = format === 'jpeg' ? 'JPEG' : format === 'png' ? 'PNG' : format === 'webp' ? 'WebP' : 'Неизвестный';
    imageFields.push({ group: 'image', label: 'Формат', value: formatName });
    if (width && height) imageFields.push({ group: 'image', label: 'Разрешение', value: `${width}×${height}` });
    imageFields.push({ group: 'image', label: 'Размер файла', value: formatBytes(buffer.length) });

    const allFields = [...imageFields, ...cleanFields];
    return {
      format,
      mime: MIME_BY_FORMAT[format],
      width,
      height,
      sizeBytes: buffer.length,
      metadataBytes,
      hasMetadata: metadataBytes > 0,
      groups: collectGroups(allFields),
      fields: allFields,
    };
  } catch {
    return base;
  }
}

export function stripImageMetadata(buffer: Buffer): StripImageMetadataResult {
  const format = detectFormat(buffer);
  try {
    if (format === 'jpeg') {
      const info = parseJpeg(buffer);
      if (info) return stripJpeg(buffer, info);
    } else if (format === 'png') {
      const chunks = parsePngChunks(buffer);
      if (chunks) return stripPng(buffer, chunks);
    } else if (format === 'webp') {
      const chunks = parseWebpChunks(buffer);
      if (chunks) return stripWebp(buffer, chunks);
    }
  } catch {
    // Повреждённый файл — возвращаем как есть.
  }
  return { buffer, format, changed: false, removedBytes: 0 };
}

/* ------------------------------------------------------------------ */
/* CRC32 и запись PNG-чанков                                           */
/* ------------------------------------------------------------------ */

let crcTable: Uint32Array | null = null;

function crc32(data: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildPngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

/**
 * Добавляет в PNG текстовые чанки tEXt (ключ → значение) перед IEND.
 * Используется демо-генератором, чтобы в демо-режиме можно было проверить
 * просмотр и очистку метаданных.
 */
export function embedPngTextChunks(buffer: Buffer, entries: Record<string, string>): Buffer {
  const chunks = parsePngChunks(buffer);
  if (!chunks || chunks.length === 0) return buffer;
  const extra: Buffer[] = [];
  for (const [key, value] of Object.entries(entries)) {
    const keyword = key.replace(/[\u0000-\u001f]/g, '').trim();
    if (!keyword || typeof value !== 'string') continue;
    const text = value.replace(/\u0000/g, '').trim();
    if (!text) continue;
    const data = Buffer.concat([
      Buffer.from(keyword, 'latin1'),
      Buffer.from([0]),
      Buffer.from(text.slice(0, 2000), 'utf8'),
    ]);
    extra.push(buildPngChunk('tEXt', data));
  }
  if (extra.length === 0) return buffer;

  const iend = chunks.find((chunk) => chunk.type === 'IEND');
  const insertAt = iend ? iend.start : buffer.length;
  return Buffer.concat([buffer.subarray(0, insertAt), ...extra, buffer.subarray(insertAt)]);
}
