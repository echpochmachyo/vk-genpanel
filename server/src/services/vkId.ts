import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { listManagedGroups } from './vk.js';

const client_id = '54993728';
const redirect_uri = 'https://echpochmachyo.github.io/vk-genpanel/auth/vk/callback/';
const random = () => randomBytes(32).toString('base64url');
const pending = new Map<string, { state: string; verifier: string; expires: number }>();
export type VkGrant = { token: string; expiresAt: number | null; refresh: string | null };
const selections = new Map<string, { grant: VkGrant; ids: Set<number>; expires: number }>();

export async function discoverGroups(proof: z.infer<typeof vkIdProof>) {
  const grant = await exchangeVkId(proof);
  const groups = await listManagedGroups(grant.token);
  if (!groups.length) return { groups, selection: null };
  if (selections.size >= 100) throw new AppError(429, 'VK_BUSY', 'Повторите вход через пять минут.');
  const selection = random();
  selections.set(selection, { grant, ids: new Set(groups.map(g => g.id)), expires: Date.now() + 300_000 });
  setTimeout(() => selections.delete(selection), 300_000).unref();
  return { selection, groups };
}

export function selectedToken(selection: string, id: number) {
  const session = selections.get(selection);
  if (!session || session.expires <= Date.now()) {
    throw new AppError(400, 'VK_SESSION', 'Срок выбора паблика истёк. Повторите вход через VK ID.');
  }
  if (!session.ids.has(id)) throw new AppError(403, 'VK_GROUP_DENIED', 'Выберите паблик из списка VK ID.');
  return session.grant;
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
  return requestGrant(entry.state, proof.deviceId, {
    grant_type: 'authorization_code', code_verifier: entry.verifier, code: proof.code,
  });
}

export async function refreshVkId(saved: string) {
  const { deviceId, refreshToken } = z.object({
    deviceId: z.string().min(1), refreshToken: z.string().min(1),
  }).parse(JSON.parse(saved));
  return requestGrant(random(), deviceId, { grant_type: 'refresh_token', refresh_token: refreshToken });
}

async function requestGrant(state: string, deviceId: string, params: Record<string, string>): Promise<VkGrant> {
  try {
    const response = await fetch('https://id.vk.com/oauth2/auth', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        client_id, redirect_uri, state, device_id: deviceId, ...params,
      }),
    });
    const result = await response.json();
    if (response.ok && !result.error && result.state === state &&
        typeof result.access_token === 'string' && result.access_token.trim()) {
      const seconds = Number(result.expires_in);
      const refreshToken = result.refresh_token ?? params.refresh_token;
      return {
        token: result.access_token,
        expiresAt: Number.isSafeInteger(seconds) && seconds > 0 && seconds < 1e10 ? Date.now() + seconds * 1000 : null,
        refresh: typeof refreshToken === 'string' && refreshToken ? JSON.stringify({ deviceId, refreshToken }) : null,
      };
    }
  } catch {
    throw new AppError(502, 'VK_CONNECTION', 'Не удалось получить ответ от VK ID. Повторите вход.');
  }
  throw new AppError(400, 'VK_EXCHANGE', 'VK ID не подтвердил вход. Проверьте Redirect URL и разрешения приложения.');
}
