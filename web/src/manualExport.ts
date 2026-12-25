// Создаём PNG только из пикселей. Исходный файл и его метаданные не попадают в экспорт.
export async function exportPng(url: string): Promise<Blob> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas недоступен');
  ctx.drawImage(image, 0, 0);
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Ошибка экспорта PNG')), 'image/png');
  });
  canvas.width = 0;
  return pixelChunks(await png.arrayBuffer());
}

// Браузер сам может добавить служебные чанки (например, разрешение pHYs).
export function pixelChunks(buffer: ArrayBuffer): Blob {
  const view = new DataView(buffer);
  const parts = [buffer.slice(0, 8)];
  for (let offset = 8; offset + 12 <= buffer.byteLength;) {
    const end = offset + view.getUint32(offset) + 12;
    if (end > buffer.byteLength) break;
    const type = String.fromCharCode(...new Uint8Array(buffer, offset + 4, 4));
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type)) parts.push(buffer.slice(offset, end));
    if (type === 'IEND') return new Blob(parts, { type: 'image/png' });
    offset = end;
  }
  throw new Error('Неполный PNG');
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function richPost(text: string, files: Blob[]): Promise<Blob> {
  const container = document.createElement('div');
  for (const line of text.split('\n')) container.append(line, document.createElement('br'));
  for (const file of files) {
    const img = document.createElement('img');
    img.src = await dataUrl(file);
    container.append(img);
  }
  return new Blob([container.innerHTML], { type: 'text/html' });
}

export function copyPost(text: string, files: Blob[]): Promise<void> {
  if (!files.length) return navigator.clipboard.writeText(text);
  // Один элемент с несколькими форматами: приложение назначения выбирает поддерживаемый.
  const formats: Record<string, Blob | Promise<Blob>> = {
    'text/html': richPost(text, files),
    'text/plain': new Blob([text], { type: 'text/plain' }),
  };
  if (files.length === 1) formats['image/png'] = files[0];
  return navigator.clipboard.write([new ClipboardItem(formats)]);
}
