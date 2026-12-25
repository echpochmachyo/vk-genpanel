import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { embedPngTextChunks, inspectImageMetadata, stripImageMetadata } from '../src/lib/exif.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-exif-test-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* Помощники: PNG                                                      */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

/** Вставляет чанки перед IEND готового PNG. */
function insertBeforeIend(buffer: Buffer, chunks: Buffer[]): Buffer {
  const iendType = buffer.indexOf(Buffer.from('IEND', 'latin1'));
  expect(iendType).toBeGreaterThan(0);
  const insertAt = iendType - 4;
  return Buffer.concat([buffer.subarray(0, insertAt), ...chunks, buffer.subarray(insertAt)]);
}

function makePng(): Buffer {
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = i & 0xff;
    png.data[i + 1] = (i * 7) & 0xff;
    png.data[i + 2] = (i * 13) & 0xff;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png, { colorType: 2 });
}

function pngTextChunk(keyword: string, value: string): Buffer {
  return pngChunk(
    'tEXt',
    Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(value, 'utf8')]),
  );
}

function pngZtxtChunk(keyword: string, value: string): Buffer {
  return pngChunk(
    'zTXt',
    Buffer.concat([
      Buffer.from(keyword, 'latin1'),
      Buffer.from([0, 0]),
      zlib.deflateSync(Buffer.from(value, 'utf8')),
    ]),
  );
}

function pngItxtChunk(keyword: string, value: string): Buffer {
  // keyword\0 + compressionFlag(0) + compressionMethod(0) + languageTag\0 + translated\0 + data
  return pngChunk(
    'iTXt',
    Buffer.concat([
      Buffer.from(keyword, 'latin1'),
      Buffer.from([0, 0, 0, 0, 0]),
      Buffer.from(value, 'utf8'),
    ]),
  );
}

function pngTimeChunk(): Buffer {
  const data = Buffer.alloc(7);
  data.writeUInt16BE(2026, 0);
  data[2] = 12;
  data[3] = 24;
  data[4] = 10;
  data[5] = 30;
  data[6] = 5;
  return pngChunk('tIME', data);
}

/* ------------------------------------------------------------------ */
/* Помощники: TIFF / EXIF                                              */
/* ------------------------------------------------------------------ */

interface TiffEntry {
  tag: number;
  type: number;
  count: number;
  bytes: Buffer;
  sub?: TiffEntry[];
}

const TIFF_TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function tiffAscii(text: string): { type: number; count: number; bytes: Buffer } {
  const bytes = Buffer.from(`${text}\u0000`, 'latin1');
  return { type: 2, count: bytes.length, bytes };
}

function tiffRationals(values: Array<[number, number]>): { type: number; count: number; bytes: Buffer } {
  const bytes = Buffer.alloc(values.length * 8);
  values.forEach(([n, d], i) => {
    bytes.writeUInt32LE(n, i * 8);
    bytes.writeUInt32LE(d, i * 8 + 4);
  });
  return { type: 5, count: values.length, bytes };
}

function ifdBlock(entries: TiffEntry[], tableOffset: number): Buffer {
  const tableSize = 2 + entries.length * 12 + 4;
  const placed: Array<{ offset: number; buffer: Buffer | null }> = [];
  let cursor = tableOffset + tableSize;
  for (const entry of entries) {
    if (entry.bytes.length <= 4 && !entry.sub) {
      placed.push({ offset: 0, buffer: entry.bytes });
    } else {
      placed.push({ offset: cursor, buffer: entry.bytes });
      cursor += entry.bytes.length;
    }
  }
  const block = Buffer.alloc(cursor - tableOffset);
  block.writeUInt16LE(entries.length, 0);
  entries.forEach((entry, i) => {
    const at = 2 + i * 12;
    const item = placed[i]!;
    block.writeUInt16LE(entry.tag, at);
    block.writeUInt16LE(entry.type, at + 2);
    block.writeUInt32LE(entry.count, at + 4);
    if (item.buffer!.length <= 4) item.buffer!.copy(block, at + 8);
    else block.writeUInt32LE(item.offset, at + 8);
  });
  // Значения длиннее 4 байт лежат в области данных после таблицы.
  for (const item of placed) {
    if (item.buffer && item.buffer.length > 4) item.buffer.copy(block, item.offset - tableOffset);
  }
  return block;
}

/** Собирает little-endian TIFF: IFD0 + опциональные суб-IFD (GPS/EXIF) и данные. */
function buildTiff(ifd0: TiffEntry[]): Buffer {
  const header = Buffer.alloc(8);
  header.write('II', 0, 'latin1');
  header.writeUInt16LE(42, 2);
  header.writeUInt32LE(8, 4);

  const ifd0TableSize = 2 + ifd0.length * 12 + 4;
  const laidOut: Array<{ entry: TiffEntry; offset: number; buffer: Buffer }> = [];
  let cursor = 8 + ifd0TableSize;

  for (const entry of ifd0) {
    if (!entry.sub) continue;
    const block = ifdBlock(entry.sub, cursor);
    laidOut.push({ entry, offset: cursor, buffer: block });
    cursor += block.length;
  }
  for (const entry of ifd0) {
    if (entry.sub || entry.bytes.length <= 4) continue;
    laidOut.push({ entry, offset: cursor, buffer: entry.bytes });
    cursor += entry.bytes.length;
  }

  const body = Buffer.alloc(cursor - 8);
  body.writeUInt16LE(ifd0.length, 0);
  let dataIndex = 2 + ifd0.length * 12 + 4;
  for (const item of laidOut) {
    item.buffer.copy(body, dataIndex);
    dataIndex += item.buffer.length;
  }
  ifd0.forEach((entry, i) => {
    const at = 2 + i * 12;
    body.writeUInt16LE(entry.tag, at);
    body.writeUInt16LE(entry.type, at + 2);
    body.writeUInt32LE(entry.count, at + 4);
    if (entry.sub || entry.bytes.length > 4) {
      const item = laidOut.find((candidate) => candidate.entry === entry)!;
      body.writeUInt32LE(item.offset, at + 8);
    } else {
      entry.bytes.copy(body, at + 8);
    }
  });

  return Buffer.concat([header, body]);
}

function tiffToExifPayload(tiff: Buffer): Buffer {
  return Buffer.concat([Buffer.from('Exif\u0000\u0000', 'latin1'), tiff]);
}

/* ------------------------------------------------------------------ */
/* Помощники: JPEG и WebP                                              */
/* ------------------------------------------------------------------ */

function jpegSegment(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(data.length + 2, 0);
  return Buffer.concat([head, length, data]);
}

interface JpegOptions {
  comment?: string;
  exifTiff?: Buffer;
  iptcRecord?: Buffer;
}

function buildJpeg(options: JpegOptions = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  if (options.comment) {
    parts.push(jpegSegment(0xfe, Buffer.from(options.comment, 'latin1')));
  }
  if (options.exifTiff) {
    parts.push(jpegSegment(0xe1, tiffToExifPayload(options.exifTiff)));
  }
  if (options.iptcRecord) {
    const name = Buffer.from([0x00, 0x00]); // пустая Pascal-строка с паддингом
    const size = Buffer.alloc(4);
    size.writeUInt32BE(options.iptcRecord.length, 0);
    const payload = Buffer.concat([
      Buffer.from('Photoshop 3.0\u0000', 'latin1'),
      Buffer.from('8BIM', 'latin1'),
      Buffer.from([0x04, 0x04]),
      name,
      size,
      options.iptcRecord,
    ]);
    parts.push(jpegSegment(0xed, payload));
  }
  // SOF0: точность 8, высота 100, ширина 200, 1 компонент.
  parts.push(
    jpegSegment(
      0xc0,
      Buffer.from([0x08, 0x00, 0x64, 0x00, 0xc8, 0x01, 0x01, 0x11, 0x00]),
    ),
  );
  // SOS + минимальные данные + EOI.
  parts.push(jpegSegment(0xda, Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00])));
  parts.push(Buffer.from([0x12, 0x34, 0xff, 0xd9]));
  return Buffer.concat(parts);
}

function iptcRecord(record: number, dataset: number, value: string): Buffer {
  const head = Buffer.from([0x1c, record, dataset]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(value.length, 0);
  return Buffer.concat([head, length, Buffer.from(value, 'latin1')]);
}

function buildWebp(): Buffer {
  const vp8xData = Buffer.alloc(10);
  vp8xData[0] = 0x08 | 0x04; // флаги: есть EXIF и XMP
  vp8xData.writeUIntLE(199, 4, 3); // ширина 200
  vp8xData.writeUIntLE(99, 7, 3); // высота 100
  const vp8x = Buffer.concat([
    Buffer.from('VP8X', 'latin1'),
    (() => {
      const size = Buffer.alloc(4);
      size.writeUInt32LE(vp8xData.length, 0);
      return size;
    })(),
    vp8xData,
  ]);

  const tiff = buildTiff([tiffEntrySoftware()]);
  const exifData = tiffToExifPayload(tiff);
  const exifSize = Buffer.alloc(4);
  exifSize.writeUInt32LE(exifData.length, 0);
  const exif = Buffer.concat([Buffer.from('EXIF', 'latin1'), exifSize, exifData]);

  // Тело RIFF: чанки без 'WEBP' (он уже в заголовке).
  const body = Buffer.concat([vp8x, exif]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}

function tiffEntrySoftware(): TiffEntry {
  return { tag: 0x0131, ...tiffAscii('Ab') };
}

/* ------------------------------------------------------------------ */
/* inspectImageMetadata: базовые отчёты                                */
/* ------------------------------------------------------------------ */

describe('inspectImageMetadata: базовый отчёт', () => {
  it('всегда содержит группу image с форматом, разрешением и размером', () => {
    const report = inspectImageMetadata(makePng());
    expect(report.format).toBe('png');
    expect(report.mime).toBe('image/png');
    expect(report.width).toBe(16);
    expect(report.height).toBe(16);
    expect(report.sizeBytes).toBeGreaterThan(0);
    expect(report.hasMetadata).toBe(false);
    expect(report.metadataBytes).toBe(0);
    expect(report.groups).toEqual(['image']);
    const labels = report.fields.map((field) => field.label);
    expect(labels).toContain('Формат');
    expect(labels).toContain('Разрешение');
    expect(labels).toContain('Размер файла');
    expect(report.fields.find((field) => field.label === 'Формат')?.value).toBe('PNG');
  });

  it('распознаёт неизвестный формат и не падает на пустых данных', () => {
    const empty = inspectImageMetadata(Buffer.alloc(0));
    expect(empty.format).toBe('unknown');
    expect(empty.mime).toBe('application/octet-stream');
    expect(empty.hasMetadata).toBe(false);
    expect(empty.width).toBeNull();

    const garbage = inspectImageMetadata(Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]));
    expect(garbage.format).toBe('unknown');
    expect(garbage.fields.map((field) => field.label)).toEqual(['Формат', 'Размер файла']);
  });
});

/* ------------------------------------------------------------------ */
/* PNG: текстовые чанки и eXIf                                         */
/* ------------------------------------------------------------------ */

describe('inspectImageMetadata: PNG', () => {
  it('читает tEXt, zTXt, iTXt, tIME и eXIf', () => {
    const buffer = insertBeforeIend(makePng(), [
      pngTextChunk('Software', 'GenPanel Demo'),
      pngZtxtChunk('Comment', 'Сжатый комментарий'),
      pngItxtChunk('Author', 'Мария Иванова'),
      pngTimeChunk(),
      pngChunk('eXIf', buildTiff([tiffEntrySoftware()])),
    ]);

    const report = inspectImageMetadata(buffer);
    expect(report.format).toBe('png');
    expect(report.hasMetadata).toBe(true);
    expect(report.metadataBytes).toBeGreaterThan(0);
    expect(report.groups).toEqual(expect.arrayContaining(['image', 'text', 'exif', 'other']));
    expect(report.groups).not.toContain('gps');

    const byLabel = new Map(
      report.fields.filter((field) => field.group === 'text').map((field) => [field.label, field.value]),
    );
    expect(byLabel.get('Программа')).toBe('GenPanel Demo');
    expect(byLabel.get('Комментарий')).toBe('Сжатый комментарий');
    expect(byLabel.get('Автор')).toBe('Мария Иванова');
    const time = report.fields.find((field) => field.group === 'other' && field.label === 'Время изменения (PNG)');
    expect(time?.value).toContain('2026-12-24');
    expect(byLabel.get('EXIF-данные')).toBeUndefined();
    const exifSoftware = report.fields.find((field) => field.group === 'exif' && field.label === 'Программа');
    expect(exifSoftware?.value).toBe('Ab');
  });

  it('stripImageMetadata удаляет метаданные и сохраняет изображение читаемым', () => {
    const buffer = insertBeforeIend(makePng(), [
      pngTextChunk('Software', 'GenPanel Demo'),
      pngTimeChunk(),
    ]);
    const before = PNG.sync.read(buffer);

    const stripped = stripImageMetadata(buffer);
    expect(stripped.format).toBe('png');
    expect(stripped.changed).toBe(true);
    expect(stripped.removedBytes).toBeGreaterThan(0);
    expect(stripped.buffer.length).toBeLessThan(buffer.length);

    const after = PNG.sync.read(stripped.buffer);
    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
    expect(Buffer.compare(Buffer.from(after.data), Buffer.from(before.data))).toBe(0);

    const report = inspectImageMetadata(stripped.buffer);
    expect(report.hasMetadata).toBe(false);
    expect(report.groups).toEqual(['image']);
  });

  it('stripImageMetadata не трогает чистый PNG', () => {
    const buffer = makePng();
    const stripped = stripImageMetadata(buffer);
    expect(stripped.changed).toBe(false);
    expect(stripped.removedBytes).toBe(0);
    expect(stripped.buffer).toBe(buffer);
  });
});

describe('embedPngTextChunks', () => {
  it('добавляет tEXt перед IEND и учитывается при чтении', () => {
    const withMeta = embedPngTextChunks(makePng(), { Software: 'GenPanel Demo', Description: 'тест' });
    const report = inspectImageMetadata(withMeta);
    expect(report.hasMetadata).toBe(true);
    expect(report.fields.filter((field) => field.group === 'text')).toHaveLength(2);

    const iendType = withMeta.indexOf(Buffer.from('IEND', 'latin1'));
    expect(iendType).toBeGreaterThan(withMeta.indexOf(Buffer.from('tEXt', 'latin1')));
  });

  it('пропускает пустые значения и не меняет не-PNG данные', () => {
    const skipped = embedPngTextChunks(makePng(), { Empty: '', Blank: '   ' });
    expect(inspectImageMetadata(skipped).hasMetadata).toBe(false);

    const garbage = Buffer.from([1, 2, 3, 4]);
    expect(embedPngTextChunks(garbage, { A: 'b' })).toBe(garbage);
  });
});

/* ------------------------------------------------------------------ */
/* JPEG: EXIF, комментарий, IPTC и GPS                                 */
/* ------------------------------------------------------------------ */

describe('inspectImageMetadata: JPEG', () => {
  it('читает EXIF (Software, Model) и COM-комментарий', () => {
    const tiff = buildTiff([
      tiffEntrySoftware(),
      { tag: 0x0110, ...tiffAscii('Canon EOS R6') },
    ]);
    const report = inspectImageMetadata(buildJpeg({ comment: 'Test comment', exifTiff: tiff }));

    expect(report.format).toBe('jpeg');
    expect(report.mime).toBe('image/jpeg');
    expect(report.width).toBe(200);
    expect(report.height).toBe(100);
    expect(report.hasMetadata).toBe(true);

    const byLabel = new Map(report.fields.map((field) => [field.label, field.value]));
    expect(byLabel.get('Комментарий')).toBe('Test comment');
    expect(byLabel.get('Программа')).toBe('Ab');
    expect(byLabel.get('Модель камеры')).toBe('Canon EOS R6');
  });

  it('читает IPTC из APP13 (Photoshop 8BIM)', () => {
    const record = iptcRecord(2, 0x19, 'travel,city');
    const report = inspectImageMetadata(buildJpeg({ iptcRecord: record }));

    expect(report.groups).toContain('iptc');
    const keywords = report.fields.find((field) => field.group === 'iptc' && field.label === 'Ключевые слова');
    expect(keywords?.value).toBe('travel,city');
  });

  it('читает GPS-координаты из суб-IFD', () => {
    const tiff = buildTiff([
      {
        tag: 0x8825,
        type: 4,
        count: 1,
        bytes: Buffer.alloc(4),
        sub: [
          { tag: 0x0001, ...tiffAscii('N') },
          tiffRationalsToEntry(0x0002, [
            [55, 1],
            [30, 1],
            [0, 1],
          ]),
          { tag: 0x0003, ...tiffAscii('E') },
          tiffRationalsToEntry(0x0004, [
            [37, 1],
            [30, 1],
            [0, 1],
          ]),
        ],
      },
    ]);
    const report = inspectImageMetadata(buildJpeg({ exifTiff: tiff }));

    expect(report.groups).toContain('gps');
    const byLabel = new Map(report.fields.filter((f) => f.group === 'gps').map((f) => [f.label, f.value]));
    expect(byLabel.get('Широта')).toBe('55.500000° с. ш.');
    expect(byLabel.get('Долгота')).toBe('37.500000° в. д.');
  });

  it('stripImageMetadata убирает EXIF, IPTC и комментарий, сохраняя размеры', () => {
    const tiff = buildTiff([
      tiffEntrySoftware(),
      { tag: 0x0110, ...tiffAscii('Canon EOS R6') },
    ]);
    const buffer = buildJpeg({
      comment: 'Тестовый комментарий',
      exifTiff: tiff,
      iptcRecord: iptcRecord(2, 0x19, 'travel,city'),
    });

    const stripped = stripImageMetadata(buffer);
    expect(stripped.changed).toBe(true);
    expect(stripped.removedBytes).toBeGreaterThan(0);

    const report = inspectImageMetadata(stripped.buffer);
    expect(report.format).toBe('jpeg');
    expect(report.width).toBe(200);
    expect(report.height).toBe(100);
    expect(report.hasMetadata).toBe(false);
    expect(report.groups).toEqual(['image']);
  });
});

function tiffRationalsToEntry(tag: number, values: Array<[number, number]>): TiffEntry {
  const rational = tiffRationals(values);
  return { tag, type: rational.type, count: rational.count, bytes: rational.bytes };
}

/* ------------------------------------------------------------------ */
/* WebP                                                                */
/* ------------------------------------------------------------------ */

describe('WebP: EXIF-чанк', () => {
  it('читает размеры и EXIF, а strip удаляет чанк и сбрасывает флаги VP8X', () => {
    const buffer = buildWebp();
    const report = inspectImageMetadata(buffer);

    expect(report.format).toBe('webp');
    expect(report.mime).toBe('image/webp');
    expect(report.width).toBe(200);
    expect(report.height).toBe(100);
    expect(report.hasMetadata).toBe(true);
    expect(report.fields.find((field) => field.group === 'exif' && field.label === 'Программа')?.value).toBe('Ab');

    const stripped = stripImageMetadata(buffer);
    expect(stripped.changed).toBe(true);
    expect(stripped.removedBytes).toBeGreaterThan(0);

    const after = inspectImageMetadata(stripped.buffer);
    expect(after.format).toBe('webp');
    expect(after.hasMetadata).toBe(false);
    expect(after.width).toBe(200);
    expect(after.height).toBe(100);

    // Флаги EXIF/XMP в VP8X сброшены.
    const vp8xIndex = stripped.buffer.indexOf(Buffer.from('VP8X', 'latin1'));
    expect(vp8xIndex).toBeGreaterThan(0);
    expect(stripped.buffer[vp8xIndex + 8]! & 0x0c).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Повреждённые данные                                                 */
/* ------------------------------------------------------------------ */

describe('повреждённые данные', () => {
  it('stripImageMetadata возвращает исходный буфер без изменений', () => {
    const garbage = Buffer.from([0x12, 0x34, 0x56, 0x78]);
    const stripped = stripImageMetadata(garbage);
    expect(stripped.changed).toBe(false);
    expect(stripped.removedBytes).toBe(0);
    expect(stripped.buffer).toBe(garbage);
  });

  it('обрезанный JPEG не приводит к исключению', () => {
    const full = buildJpeg({ comment: 'Trim me' });
    const truncated = full.subarray(0, 24);
    const report = inspectImageMetadata(truncated);
    expect(report.format).toBe('jpeg');

    const stripped = stripImageMetadata(truncated);
    expect(stripped.buffer.length).toBeLessThanOrEqual(truncated.length);
  });
});
