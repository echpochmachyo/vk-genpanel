import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.js';

const client_id = '54993728';
const redirect_uri = 'https://echpochmachyo.github.io/vk-genpanel/auth/vk/callback/';
const random = () => randomBytes(32).toString('base64url');
const pending = new Map<string, { state: string; verifier: string; expires: number }>();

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
