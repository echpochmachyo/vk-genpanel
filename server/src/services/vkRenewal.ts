import { getAppSecret } from '../config.js';
import { db } from '../db.js';
import { AppError } from '../errors.js';
import { decryptSecret, encryptSecret, secretHint } from '../lib/crypto.js';
import { listCommunities } from '../store.js';
import { listManagedGroups, verifyVkCommunity } from './vk.js';
import { exchangeVkId, refreshVkId } from './vkId.js';

let busy = false;

export async function renewCommunities(proof?: Parameters<typeof exchangeVkId>[0]) {
  if (busy) throw new AppError(409, 'VK_BUSY', 'Обновление ключей уже идёт.');
  busy = true;
  try {
    const secret = getAppSecret();
    const rows = db.prepare(`SELECT id, vk_group_id, vk_refresh, token_encrypted FROM communities
      WHERE is_demo = 0 AND vk_group_id > 0 AND token_encrypted <> ''`).all() as unknown as {
        id: string; vk_group_id: number; vk_refresh: string | null; token_encrypted: string;
      }[];
    // У пабликов, подключённых одним входом, общий одноразовый refresh_token.
    const batches = new Map<string | null, typeof rows>();
    for (const row of rows) {
      if (!batches.has(row.vk_refresh)) batches.set(row.vk_refresh, []);
      batches.get(row.vk_refresh)!.push(row);
    }
    const results: { id: string; message: string; ok: boolean }[] = [];
    const save = db.prepare(`UPDATE communities SET token_encrypted=?, token_hint=?, vk_expires_at=?,
      vk_refresh=?, updated_at=? WHERE id=? AND token_encrypted=?`);
    const rotate = db.prepare('UPDATE communities SET vk_refresh=? WHERE id=? AND token_encrypted=?');
    for (const [saved, batch] of batches) {
      let grant;
      let allowed: Set<number> | undefined;
      try {
        if (saved) {
          grant = await refreshVkId(decryptSecret(saved, secret));
        } else {
          if (!proof) throw new AppError(400, 'VK_SESSION', 'Требуется вход через VK ID.');
          grant = await exchangeVkId(proof);
          allowed = new Set((await listManagedGroups(grant.token)).map(g => g.id));
        }
      } catch (error) {
        for (const row of batch) {
          if (saved && error instanceof AppError && error.code === 'VK_EXCHANGE') rotate.run(null, row.id, row.token_encrypted);
          results.push({ id: row.id, ok: false, message: error instanceof AppError && error.code === 'VK_CONNECTION'
            ? 'VK ID недоступен. Повторите позже.' : 'Требуется повторный вход через VK ID.' });
        }
        continue;
      }
      const next = grant.refresh ? encryptSecret(grant.refresh, secret) : null;
      if (saved) {
        for (const row of batch) rotate.run(next, row.id, row.token_encrypted);
      }
      for (const row of batch) {
        try {
          if (allowed && !allowed.has(row.vk_group_id)) {
            throw new AppError(403, 'VK_GROUP_DENIED', 'Войдите под другим аккаунтом.');
          }
          const group = await verifyVkCommunity(grant.token, String(row.vk_group_id), { checkPublishing: true });
          if (group.id !== row.vk_group_id) throw new AppError(400, 'VK_GROUP_ID', 'VK вернул другой паблик.');
          const updated = save.run(encryptSecret(grant.token, secret), secretHint(grant.token), grant.expiresAt,
            next, new Date().toISOString(), row.id, row.token_encrypted);
          if (!updated.changes) throw new AppError(409, 'VK_CHANGED', 'Подключение уже изменилось.');
          results.push({ id: row.id, ok: true, message: 'Обновлён' });
        } catch (error) {
          results.push({ id: row.id, ok: false, message: error instanceof AppError ? error.message : 'Не удалось проверить доступ.' });
        }
      }
    }
    return { communities: listCommunities(), results };
  } finally {
    busy = false;
  }
}
