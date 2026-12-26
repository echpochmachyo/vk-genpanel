import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { listManagedGroups } from './vk.js';

const client_id = '54993728';
const redirect_uri = 'https://echpochmachyo.github.io/vk-genpanel/auth/vk/callback/';
const random = () => randomBytes(32).toString('base64url');
const pending = new Map<string, { state: string; verifier: string; expires: number }>();
const selections = new Map<string, { token: string; ids: Set<number>; expires: number }>();

export async function discoverGroups(proof: z.infer<typeof vkIdProof>) {
  const token = await exchangeVkId(proof);
  const groups = await listManagedGroups(token);
  if (!groups.length) return { groups, selection: null };
  if (selections.size >= 100) throw new AppError(429, 'VK_BUSY', 'Повторите вход через пять минут.');
  const selection = random();
  selections.set(selection, { token, ids: new Set(groups.map(g => g.id)), expires: Date.now() + 300_000 });
  setTimeout(() => selections.delete(selection), 300_000).unref();
  return { selection, groups };
}

export function selectedToken(selection: string, id: number) {
  const session = selections.get(selection);
  if (!session || session.expires <= Date.now()) {
    throw new AppError(400, 'VK_SESSION', 'Срок выбора паблика истёк. Повторите вход через VK ID.');
  }
  if (!session.ids.has(id)) throw new AppError(403, 'VK_GROUP_DENIED', 'Выберите паблик из списка VK ID.');
  return session.token;
}

export function finishSelection(selection: string, id: number) {
  // Пока VK проверял права, другой запрос мог уже завершить выбор.
  selectedToken(selection, id);
  selections.delete(selection);
}

export function startVkId() {
  const now = Date.now();
  for (const [key, entry] of pending) if (entry.expires <= now) pending.delete(key);
  if (pending.size >= 100) throw new AppError(429, 'VK_BUSY', 'Слишком много попыток входа. Попробуйте через пять минут.');
  const ticket = random();
  const state = random();
  const verifier = random();
  pending.set(ticket, { state, verifier, expires: now + 300_000 });
  const params = new URLSearchParams({
    client_id, redirect_uri, response_type: 'code', state, scope: 'wall photos groups',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return { ticket, state, url: 'https://id.vk.com/authorize?' + params };
}

export const vkIdProof = z.object({
  ticket: z.string().length(43), state: z.string().length(43),
  code: z.string().min(1).max(4096), deviceId: z.string().min(1).max(1024),
});

export async function exchangeVkId(proof: z.infer<typeof vkIdProof>) {
  const entry = pending.get(proof.ticket);
  pending.delete(proof.ticket);
  if (!entry || entry.expires <= Date.now() || entry.state !== proof.state) {
    throw new AppError(400, 'VK_SESSION', 'Сеанс VK ID недействителен. Повторите вход.');
  }
  try {
    const response = await fetch('https://id.vk.com/oauth2/auth', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        client_id, redirect_uri, grant_type: 'authorization_code', state: entry.state,
        code_verifier: entry.verifier, device_id: proof.deviceId, code: proof.code,
      }),
    });
    const result = await response.json();
    if (response.ok && !result.error && result.state === entry.state &&
        typeof result.access_token === 'string' && result.access_token.trim()) {
      return result.access_token as string;
    }
  } catch {
    throw new AppError(502, 'VK_CONNECTION', 'Не удалось получить ответ от VK ID. Повторите вход.');
  }
  throw new AppError(400, 'VK_EXCHANGE', 'VK ID не подтвердил вход. Проверьте Redirect URL и разрешения приложения.');
}
