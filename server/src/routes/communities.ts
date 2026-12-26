import { Router } from 'express';
import { z } from 'zod';
import { getAppSecret } from '../config.js';
import { AppError } from '../errors.js';
import { asyncRoute, param, parseBody } from '../http.js';
import { encryptSecret, secretHint } from '../lib/crypto.js';
import { deleteMediaFiles } from '../lib/media.js';
import { colorFromString, newId, normalizeCommunityQuery } from '../lib/text.js';
import { cancelJobsForCommunity } from '../services/imageJobs.js';
import { MAX_SYSTEM_PROMPT_LENGTH } from '../services/settings.js';
import { verifyVkCommunity } from '../services/vk.js';
import { renewCommunities } from '../services/vkRenewal.js';
import { discoverGroups, exchangeVkId, finishSelection, selectedToken, startVkId, vkIdProof } from '../services/vkId.js';
import {
  createCommunity,
  deleteCommunity,
  getCommunity,
  getCommunityByVkGroupId,
  getDefaultWorkflow,
  getRawCommunity,
  getWorkflow,
  listCommunities,
  listPosts,
  nextLocalGroupId,
  updateCommunity,
  updateCommunityToken,
} from '../store.js';

export const communitiesRouter = Router();

communitiesRouter.get('/', (_req, res) => {
  res.json({ communities: listCommunities() });
});

communitiesRouter.post('/vk-id/start', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(startVkId());
});

communitiesRouter.post('/vk-id/refresh', asyncRoute(async (req, res) => {
  const { proof } = parseBody(z.object({ proof: vkIdProof.optional() }), req);
  res.set('Cache-Control', 'no-store').json(await renewCommunities(proof));
}));

communitiesRouter.post('/vk-id/groups', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await discoverGroups(parseBody(vkIdProof, req)));
}));

const credential = z.union([z.string().trim().min(1, 'Укажите пользовательский токен VK.').max(2000), vkIdProof,
  z.object({ selection: z.string().length(43) })]);

async function resolveToken(key: z.infer<typeof credential>, target: string) {
  if (typeof key === 'string') return { token: key, expiresAt: null, refresh: null };
  return 'selection' in key ? selectedToken(key.selection, Number(target)) : exchangeVkId(key);
}
const tokenSchema = z.object({
  token: credential,
  query: z.string().trim().max(300).optional(),
});

const createSchema = tokenSchema.extend({
  token: credential.or(z.literal('')).optional(),
  name: z.string().trim().max(150).optional(),
});

communitiesRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const body = parseBody(createSchema, req);
    const { query: normalizedQuery, numericGroupId } = normalizeCommunityQuery(body.query ?? '');
    if ((!normalizedQuery && (body.query || body.token || !body.name)) || (normalizedQuery && !/^[a-z0-9_.-]+$/i.test(normalizedQuery))) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Не удалось распознать сообщество. Введите числовой ID, короткое имя или ссылку вида vk.com/название.');
    }
    if (numericGroupId !== null) {
      const existing = getCommunityByVkGroupId(numericGroupId);
      if (existing) {
        throw new AppError(409, 'COMMUNITY_EXISTS', `Сообщество «${existing.name}» уже добавлено в панель.`);
      }
    }

    const grant = body.token ? await resolveToken(body.token, normalizedQuery) : null;
    const token = grant?.token;
    if (!token) {
      const screenName = numericGroupId ? '' : normalizedQuery;
      if (screenName && listCommunities().some((item) => item.screenName.toLowerCase() === screenName.toLowerCase())) {
        throw new AppError(409, 'COMMUNITY_EXISTS', 'Паблик с таким адресом уже добавлен.');
      }
      const name = body.name || (numericGroupId ? `Паблик ${numericGroupId}` : screenName);
      const community = createCommunity({
        id: newId(), name, screenName, vkGroupId: numericGroupId ?? nextLocalGroupId(),
        ownerId: numericGroupId ? -numericGroupId : 0, avatarUrl: null, color: colorFromString(name),
        isDemo: false, tokenEncrypted: '', tokenHint: null, defaultWorkflowId: getDefaultWorkflow()?.id ?? null,
      });
      res.status(201).json({ community });
      return;
    }
    const info = await verifyVkCommunity(token, normalizedQuery, { checkPublishing: true });
    if (typeof body.token === 'object' && 'selection' in body.token && info.id !== Number(normalizedQuery)) {
      throw new AppError(400, 'VK_TOKEN_MISMATCH', 'VK вернул другой ID сообщества.');
    }

    // Короткое имя могло привести к уже добавленному сообществу — проверяем ещё раз по ID.
    const duplicate = getCommunityByVkGroupId(info.id);
    if (duplicate) {
      throw new AppError(409, 'COMMUNITY_EXISTS', `Сообщество «${duplicate.name}» уже добавлено в панель.`);
    }

    if (typeof body.token === 'object' && 'selection' in body.token) finishSelection(body.token.selection, info.id);
    const community = createCommunity({
      id: newId(),
      name: info.name,
      screenName: info.screenName,
      vkGroupId: info.id,
      ownerId: -Math.abs(info.id),
      avatarUrl: info.avatarUrl,
      color: colorFromString(info.screenName || String(info.id)),
      isDemo: false,
      tokenEncrypted: encryptSecret(token, getAppSecret()),
      tokenHint: secretHint(token),
      vkExpiresAt: grant.expiresAt,
      refreshEncrypted: grant.refresh ? encryptSecret(grant.refresh, getAppSecret()) : null,
      defaultWorkflowId: getDefaultWorkflow()?.id ?? null,
    });

    res.status(201).json({ community });
  }),
);

communitiesRouter.put(
  '/:id/token',
  asyncRoute(async (req, res) => {
    const id = param(req, 'id');
    const existing = getCommunity(id);
    if (!existing) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
    if (existing.isDemo) throw new AppError(400, 'DEMO_COMMUNITY', 'Демо-паблик не использует ключ VK.');
    const { token: key, query } = parseBody(tokenSchema, req);
    const target = existing.vkGroupId > 0 ? String(existing.vkGroupId) : normalizeCommunityQuery(query || existing.screenName).query;
    if (!target) throw new AppError(400, 'VALIDATION_ERROR', 'Укажите адрес паблика VK.');
    const { token, expiresAt, refresh } = await resolveToken(key, target);
    const info = await verifyVkCommunity(token, target, { checkPublishing: true });
    if ((existing.vkGroupId > 0 || (typeof key === 'object' && 'selection' in key)) && info.id !== Number(target)) {
      throw new AppError(400, 'VK_TOKEN_MISMATCH', 'VK вернул другой ID сообщества. Проверьте выбранный паблик.');
    }
    const duplicate = getCommunityByVkGroupId(info.id);
    if (duplicate && duplicate.id !== id) throw new AppError(409, 'COMMUNITY_EXISTS', 'Этот паблик VK уже подключён.');
    if (typeof key === 'object' && 'selection' in key) finishSelection(key.selection, info.id);
    const community = updateCommunityToken(id, encryptSecret(token, getAppSecret()), secretHint(token), info,
      expiresAt, refresh ? encryptSecret(refresh, getAppSecret()) : null);
    if (!community) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
    res.json({ community });
  }),
);

const updateCommunitySchema = z.object({
  /** Закреплённый за пабликом workflow; null — использовать общий workflow по умолчанию. */
  defaultWorkflowId: z.string().max(200).nullable().optional(),
  systemPrompt: z.string().trim().max(MAX_SYSTEM_PROMPT_LENGTH,
    `Системный промпт слишком длинный (максимум ${MAX_SYSTEM_PROMPT_LENGTH} знаков).`).nullable().optional(),
}).refine((body) => body.defaultWorkflowId !== undefined || body.systemPrompt !== undefined, 'Нет изменений.');

communitiesRouter.patch('/:id', (req, res) => {
  const id = param(req, 'id');
  const existing = getCommunity(id);
  if (!existing) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
  const body = parseBody(updateCommunitySchema, req);

  const defaultWorkflowId = body.defaultWorkflowId === '' ? null : body.defaultWorkflowId;
  if (defaultWorkflowId != null) {
    const workflow = getWorkflow(defaultWorkflowId);
    if (!workflow) {
      throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Выбранный workflow не найден в библиотеке.');
    }
  }

  const community = updateCommunity(id, { defaultWorkflowId, systemPrompt: body.systemPrompt === '' ? null : body.systemPrompt });
  if (!community) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');
  res.json({ community });
});

communitiesRouter.delete('/:id', (req, res) => {
  const id = param(req, 'id');
  const raw = getRawCommunity(id);
  if (!raw) throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Сообщество не найдено.');

  cancelJobsForCommunity(id);
  for (const post of listPosts(id)) {
    deleteMediaFiles(post.images);
  }
  deleteCommunity(id);
  res.json({ ok: true });
});
