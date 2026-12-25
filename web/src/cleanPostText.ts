// Удаляем реплики помощника только на границах поста, а не внутри цитат и абзацев.
const introduction = /^(?:конечно[!.,:] *)?(?:вот )?(?:ваш |готовый |вариант )?(?:текст поста|пост|вариант поста|текст для поста|текст для публикации)(?: для (?:вк|вконтакте|вашего (?:паблика|сообщества)))?[:!] *$/iu;
const afterword = /^(?:(?:если (?:хотите|нужно|нужны правки), (?:я )?могу (?:переписать|адаптировать|доработать|сократить)|хотите, (?:я )?(?:перепишу|адаптирую|доработаю|сокращу)) (?:этот )?(?:текст|пост)|если (?:хотите|нужно), (?:я )?могу (?:подготовить|предложить) ещё (?:один )?вариант поста)(?: [^.!?#]*)?[.!?]?$/iu;

function cleanLine(line: string): string {
  return line.trim()
    .replace(/[ \t\u00a0\u2000-\u200a\u202f]+/g, ' ')
    .replace(/^#{1,6} +/, '')
    .replace(/^(?:```(?:markdown|md|text)?|---+|\*\*\*+)$/i, '')
    .replace(/\[([^\[\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g, '$1: $2')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)_([^_\s][^_]*?)_(?=$|[\s.,!?:;])/g, '$1$2')
    .replace(/(^|\s)__([^_]+)__(?=$|[\s.,!?:;])/g, '$1$2')
    .replace(/(^|\s)\*([^*\s][^*]*?)\*(?=$|[\s.,!?:;])/g, '$1$2')
    .replace(/^\* /, '• ')
    .replace(/^(?:заголовок|текст поста|основной текст|призыв к действию|хештеги|хэштеги): */iu, '')
    .replace(/^(?:важно отметить|стоит отметить|следует отметить|не секрет), что ([а-яё])/iu,
      (_, first: string) => first.toUpperCase())
    .replace(/ +([,.;!?])/g, '$1');
}

export function cleanPostText(text: string): string {
  const lines = text
    .replace(/[\u00ad\u200b\u200e\u200f\u2060\ufeff]/g, '')
    .replace(/(?<=[а-яёa-z0-9])[\u200c\u200d]+(?=[а-яёa-z0-9])/giu, '')
    .split(/\r\n?|\n/).map(cleanLine);
  const first = lines.findIndex(Boolean);
  if (first < 0) return text;
  if (/^конечно[!.]$/iu.test(lines[first])) {
    const next = lines.findIndex((line, i) => i > first && Boolean(line));
    if (next >= 0 && introduction.test(lines[next])) lines[first] = lines[next] = '';
  } else if (introduction.test(lines[first])) {
    lines[first] = '';
  }
  let last = lines.length - 1;
  while (last >= 0 && !lines[last]) last--;
  if (last >= 0 && afterword.test(lines[last])) lines[last] = '';
  const cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return cleaned && cleaned.length <= 20_000 ? cleaned : text;
}

// В ручном экспорте сохраняем авторскую пунктуацию.
export function cleanEditorText(text: string): string {
  return cleanPostText(text).replace(/\d[—–](?=\d)|[—–]/gu, match => match.length === 1 ? '-' : match);
}
