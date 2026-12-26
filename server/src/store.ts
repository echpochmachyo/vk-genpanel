import { db } from './db.js';
import { nowIso } from './lib/text.js';
import type {
  Community,
  Job,
  JobStatus,
  JobType,
  Post,
  PostImage,
  PostStatus,
  RawCommunity,
  Workflow,
} from './types.js';

function asRecord<T>(value: unknown): T | undefined {
  return (value ?? undefined) as T | undefined;
}

function bool(value: unknown): boolean {
  return Boolean(Number(value));
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function getAllDbSettings(): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const result: Record<string, string> = {};
  for (const row of rows) result[row.key] = row.value;
  return result;
}

export function setDbSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, nowIso());
}

export function deleteDbSetting(key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

/* ------------------------------------------------------------------ */
/* Communities                                                         */
/* ------------------------------------------------------------------ */

interface CommunityRow {
  id: string;
  name: string;
  screen_name: string;
  vk_group_id: number;
  owner_id: number;
  avatar_url: string | null;
  color: string;
  is_demo: number;
  token_encrypted: string;
  token_hint: string | null;
  vk_expires_at: number | null;
  vk_refresh: string | null;
  default_workflow_id: string | null;
  system_prompt: string | null;
  created_at: string;
}

function mapCommunity(row: CommunityRow): RawCommunity {
  return {
    id: row.id,
    name: row.name,
    screenName: row.screen_name,
    vkGroupId: Number(row.vk_group_id),
    ownerId: Number(row.owner_id),
    avatarUrl: row.avatar_url,
    color: row.color,
    isDemo: bool(row.is_demo),
    tokenHint: row.token_hint,
    vkExpiresAt: row.vk_expires_at,
    vkCanRefresh: Boolean(row.vk_refresh),
    defaultWorkflowId: row.default_workflow_id,
    systemPrompt: row.system_prompt,
    createdAt: row.created_at,
    tokenEncrypted: row.token_encrypted,
  };
}

export function toPublicCommunity(raw: RawCommunity): Community {
  const { tokenEncrypted: _token, ...rest } = raw;
  return rest;
}

export function listCommunities(): Community[] {
  const rows = db.prepare('SELECT * FROM communities ORDER BY created_at ASC').all() as unknown as CommunityRow[];
  return rows.map((row) => toPublicCommunity(mapCommunity(row)));
}

export function getRawCommunity(id: string): RawCommunity | null {
  const row = asRecord<CommunityRow>(db.prepare('SELECT * FROM communities WHERE id = ?').get(id));
  return row ? mapCommunity(row) : null;
}

export function getCommunity(id: string): Community | null {
  const raw = getRawCommunity(id);
  return raw ? toPublicCommunity(raw) : null;
}

export function getCommunityByVkGroupId(vkGroupId: number): Community | null {
  const row = asRecord<CommunityRow>(db.prepare('SELECT * FROM communities WHERE vk_group_id = ?').get(vkGroupId));
  return row ? toPublicCommunity(mapCommunity(row)) : null;
}

export function findDemoCommunity(): Community | null {
  const row = asRecord<CommunityRow>(
    db.prepare('SELECT * FROM communities WHERE is_demo = 1 ORDER BY created_at ASC LIMIT 1').get(),
  );
  return row ? toPublicCommunity(mapCommunity(row)) : null;
}

export interface CreateCommunityInput {
  id: string;
  name: string;
  screenName: string;
  vkGroupId: number;
  ownerId: number;
  avatarUrl: string | null;
  color: string;
  isDemo: boolean;
  tokenEncrypted: string;
  tokenHint: string | null;
  vkExpiresAt?: number | null;
  refreshEncrypted?: string | null;
  defaultWorkflowId: string | null;
}

export function createCommunity(input: CreateCommunityInput): Community {
  const now = nowIso();
  db.prepare(
    `INSERT INTO communities
      (id, name, screen_name, vk_group_id, owner_id, avatar_url, color, is_demo, token_encrypted, token_hint, vk_expires_at, vk_refresh, default_workflow_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.name,
    input.screenName,
    input.vkGroupId,
    input.ownerId,
    input.avatarUrl,
    input.color,
    input.isDemo ? 1 : 0,
    input.tokenEncrypted,
    input.tokenHint,
    input.vkExpiresAt ?? null,
    input.refreshEncrypted ?? null,
    input.defaultWorkflowId,
    now,
    now,
  );
  return getCommunity(input.id)!;
}

// У локальных пабликов без числового ID — отдельный диапазон, не пересекающийся с VK.
export function nextLocalGroupId(): number {
  const row = db.prepare('SELECT COALESCE(MIN(vk_group_id), 0) - 1 AS id FROM communities WHERE vk_group_id < 0').get();
  return Number(row!.id);
}

export function updateCommunityToken(id: string, encrypted: string, hint: string | null,
  group: { id: number; screenName: string; avatarUrl: string | null },
  expiresAt: number | null = null, refreshEncrypted: string | null = null): Community | null {
  db.prepare(`UPDATE communities SET token_encrypted = ?, token_hint = ?, vk_group_id = ?, owner_id = ?,
    screen_name = ?, avatar_url = ?, updated_at = ?, vk_expires_at = ?, vk_refresh = ? WHERE id = ?`).run(
    encrypted, hint, group.id, -group.id, group.screenName, group.avatarUrl, nowIso(), expiresAt, refreshEncrypted, id,
  );
  return getCommunity(id);
}

export function deleteCommunity(id: string): void {
  db.prepare('DELETE FROM communities WHERE id = ?').run(id);
}

export interface UpdateCommunityPatch {
  defaultWorkflowId?: string | null;
  systemPrompt?: string | null;
}

export function updateCommunity(id: string, patch: UpdateCommunityPatch): Community | null {
  db.prepare(`UPDATE communities SET
    default_workflow_id = CASE WHEN ? THEN ? ELSE default_workflow_id END,
    system_prompt = CASE WHEN ? THEN ? ELSE system_prompt END,
    updated_at = ? WHERE id = ?`).run(
    Number(patch.defaultWorkflowId !== undefined), patch.defaultWorkflowId ?? null,
    Number(patch.systemPrompt !== undefined), patch.systemPrompt ?? null,
    nowIso(), id,
  );
  return getCommunity(id);
}

export function recentPostSnippets(communityId: string, limit = 3): string[] {
  const rows = db
    .prepare(
      `SELECT post_text FROM posts
       WHERE community_id = ? AND post_text <> '' AND status <> 'draft'
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(communityId, limit) as Array<{ post_text: string }>;
  return rows.map((row) => row.post_text.slice(0, 400));
}

/* ------------------------------------------------------------------ */
/* Workflows                                                           */
/* ------------------------------------------------------------------ */

interface WorkflowRow {
  id: string;
  name: string;
  file_path: string;
  file_name: string;
  managed: number;
  format: string;
  node_count: number;
  prompt_node_id: string;
  prompt_input: string;
  prompt_class_type: string;
  negative_node_id: string | null;
  negative_input: string | null;
  is_default: number;
  created_at: string;
}

function mapWorkflow(row: WorkflowRow): Workflow {
  return {
    id: row.id,
    name: row.name,
    filePath: row.file_path,
    fileName: row.file_name,
    managed: bool(row.managed),
    format: row.format === 'ui' ? 'ui' : 'api',
    nodeCount: Number(row.node_count),
    promptNodeId: row.prompt_node_id,
    promptInput: row.prompt_input,
    promptClassType: row.prompt_class_type,
    negativeNodeId: row.negative_node_id,
    negativeInput: row.negative_input,
    isDefault: bool(row.is_default),
    createdAt: row.created_at,
  };
}

export function listWorkflows(): Workflow[] {
  const rows = db
    .prepare('SELECT * FROM workflows ORDER BY is_default DESC, created_at ASC')
    .all() as unknown as WorkflowRow[];
  return rows.map(mapWorkflow);
}

export function getWorkflow(id: string): Workflow | null {
  const row = asRecord<WorkflowRow>(db.prepare('SELECT * FROM workflows WHERE id = ?').get(id));
  return row ? mapWorkflow(row) : null;
}

export function getDefaultWorkflow(): Workflow | null {
  const row = asRecord<WorkflowRow>(
    db.prepare('SELECT * FROM workflows ORDER BY is_default DESC, created_at ASC LIMIT 1').get(),
  );
  return row ? mapWorkflow(row) : null;
}

export function findWorkflowByFilePath(filePath: string): Workflow | null {
  const row = asRecord<WorkflowRow>(db.prepare('SELECT * FROM workflows WHERE file_path = ? LIMIT 1').get(filePath));
  return row ? mapWorkflow(row) : null;
}

export interface CreateWorkflowInput {
  id: string;
  name: string;
  filePath: string;
  fileName: string;
  managed: boolean;
  format: 'api' | 'ui';
  nodeCount: number;
  promptNodeId: string;
  promptInput: string;
  promptClassType: string;
  negativeNodeId: string | null;
  negativeInput: string | null;
  isDefault: boolean;
}

function clearDefaultWorkflows(): void {
  db.prepare('UPDATE workflows SET is_default = 0').run();
}

export function createWorkflow(input: CreateWorkflowInput): Workflow {
  const now = nowIso();
  const hasDefault = Boolean(db.prepare('SELECT 1 AS x FROM workflows WHERE is_default = 1 LIMIT 1').get());
  const makeDefault = input.isDefault || !hasDefault;
  if (makeDefault) clearDefaultWorkflows();

  db.prepare(
    `INSERT INTO workflows
      (id, name, file_path, file_name, managed, format, node_count, prompt_node_id, prompt_input, prompt_class_type,
       negative_node_id, negative_input, is_default, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.name,
    input.filePath,
    input.fileName,
    input.managed ? 1 : 0,
    input.format,
    input.nodeCount,
    input.promptNodeId,
    input.promptInput,
    input.promptClassType,
    input.negativeNodeId,
    input.negativeInput,
    makeDefault ? 1 : 0,
    now,
  );
  return getWorkflow(input.id)!;
}

export interface UpdateWorkflowPatch {
  name?: string;
  promptNodeId?: string;
  promptInput?: string;
  promptClassType?: string;
  negativeNodeId?: string | null;
  negativeInput?: string | null;
}

export function updateWorkflow(id: string, patch: UpdateWorkflowPatch): Workflow | null {
  const columns: Record<keyof UpdateWorkflowPatch, string> = {
    name: 'name',
    promptNodeId: 'prompt_node_id',
    promptInput: 'prompt_input',
    promptClassType: 'prompt_class_type',
    negativeNodeId: 'negative_node_id',
    negativeInput: 'negative_input',
  };
  const sets: string[] = [];
  const values: Array<string | null> = [];
  for (const key of Object.keys(columns) as Array<keyof UpdateWorkflowPatch>) {
    const value = patch[key];
    if (value === undefined) continue;
    sets.push(`${columns[key]} = ?`);
    values.push(value);
  }
  if (sets.length > 0) {
    db.prepare(`UPDATE workflows SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }
  return getWorkflow(id);
}

export function setDefaultWorkflow(id: string): Workflow | null {
  db.exec('BEGIN');
  try {
    if (!db.prepare('SELECT 1 AS x FROM workflows WHERE id = ?').get(id)) {
      db.exec('ROLLBACK');
      return null;
    }
    clearDefaultWorkflows();
    db.prepare('UPDATE workflows SET is_default = 1 WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getWorkflow(id);
}

export function deleteWorkflow(id: string): { deleted: Workflow | null; nextDefaultId: string | null } {
  const existing = getWorkflow(id);
  if (!existing) return { deleted: null, nextDefaultId: null };
  db.exec('BEGIN');
  let nextDefaultId: string | null = null;
  try {
    db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
    if (existing.isDefault) {
      const next = asRecord<{ id: string }>(
        db.prepare('SELECT id FROM workflows ORDER BY created_at ASC LIMIT 1').get(),
      );
      if (next) {
        db.prepare('UPDATE workflows SET is_default = 1 WHERE id = ?').run(next.id);
        nextDefaultId = next.id;
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { deleted: existing, nextDefaultId };
}

/* ------------------------------------------------------------------ */
/* Posts                                                               */
/* ------------------------------------------------------------------ */

interface PostRow {
  id: string;
  community_id: string;
  topic: string;
  length: string;
  use_system_prompt: number;
  model: string;
  post_text: string;
  image_prompt: string;
  negative_prompt: string;
  workflow_id: string | null;
  workflow_name: string | null;
  images: string;
  status: string;
  vk_post_id: number | null;
  vk_post_url: string | null;
  published_at: string | null;
  publish_error: string | null;
  created_at: string;
  updated_at: string;
}

function mapPost(row: PostRow): Post {
  return {
    id: row.id,
    communityId: row.community_id,
    topic: row.topic,
    length: row.length,
    useSystemPrompt: bool(row.use_system_prompt),
    model: row.model,
    postText: row.post_text,
    imagePrompt: row.image_prompt,
    negativePrompt: row.negative_prompt,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    images: parseJson<PostImage[]>(row.images, []),
    status: row.status as PostStatus,
    vkPostId: row.vk_post_id === null ? null : Number(row.vk_post_id),
    vkPostUrl: row.vk_post_url,
    publishedAt: row.published_at,
    publishError: row.publish_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listPosts(communityId: string): Post[] {
  const rows = db
    .prepare('SELECT * FROM posts WHERE community_id = ? ORDER BY created_at DESC')
    .all(communityId) as unknown as PostRow[];
  return rows.map(mapPost);
}

export function getPost(id: string): Post | null {
  const row = asRecord<PostRow>(db.prepare('SELECT * FROM posts WHERE id = ?').get(id));
  return row ? mapPost(row) : null;
}

export interface CreatePostInput {
  id: string;
  communityId: string;
  topic: string;
  length: string;
  useSystemPrompt: boolean;
  model: string;
  postText: string;
  imagePrompt: string;
  negativePrompt: string;
  workflowId: string | null;
  workflowName: string | null;
}

export function createPost(input: CreatePostInput): Post {
  const now = nowIso();
  db.prepare(
    `INSERT INTO posts
      (id, community_id, topic, format, tone, length, use_system_prompt, model, post_text, image_prompt, negative_prompt,
       workflow_id, workflow_name, images, status, created_at, updated_at)
     VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'draft', ?, ?)`,
  ).run(
    input.id,
    input.communityId,
    input.topic,
    input.length,
    input.useSystemPrompt ? 1 : 0,
    input.model,
    input.postText,
    input.imagePrompt,
    input.negativePrompt,
    input.workflowId,
    input.workflowName,
    now,
    now,
  );
  return getPost(input.id)!;
}

export interface UpdatePostPatch {
  postText?: string;
  imagePrompt?: string;
  negativePrompt?: string;
  workflowId?: string | null;
  workflowName?: string | null;
  images?: PostImage[];
  status?: PostStatus;
  vkPostId?: number | null;
  vkPostUrl?: string | null;
  publishedAt?: string | null;
  publishError?: string | null;
}

const POST_COLUMNS: Record<keyof UpdatePostPatch, string> = {
  postText: 'post_text',
  imagePrompt: 'image_prompt',
  negativePrompt: 'negative_prompt',
  workflowId: 'workflow_id',
  workflowName: 'workflow_name',
  images: 'images',
  status: 'status',
  vkPostId: 'vk_post_id',
  vkPostUrl: 'vk_post_url',
  publishedAt: 'published_at',
  publishError: 'publish_error',
};

export function updatePost(id: string, patch: UpdatePostPatch): Post | null {
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  for (const key of Object.keys(POST_COLUMNS) as Array<keyof UpdatePostPatch>) {
    const value = patch[key];
    if (value === undefined) continue;
    sets.push(`${POST_COLUMNS[key]} = ?`);
    if (key === 'images') {
      values.push(JSON.stringify(value));
    } else if (typeof value === 'boolean') {
      values.push(value ? 1 : 0);
    } else {
      values.push((value ?? null) as string | number | null);
    }
  }
  sets.push('updated_at = ?');
  values.push(nowIso());
  db.prepare(`UPDATE posts SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return getPost(id);
}

export function deletePost(id: string): void {
  db.prepare('DELETE FROM posts WHERE id = ?').run(id);
}

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */

interface JobRow {
  id: string;
  post_id: string;
  community_id: string;
  type: string;
  status: string;
  progress: number;
  stage: string;
  message: string;
  error: string | null;
  result: string | null;
  created_at: string;
  updated_at: string;
}

function mapJob(row: JobRow): Job {
  return {
    id: row.id,
    postId: row.post_id,
    communityId: row.community_id,
    type: (row.type === 'image' ? 'image' : row.type) as JobType,
    status: row.status as JobStatus,
    progress: Number(row.progress),
    stage: row.stage,
    message: row.message,
    error: row.error,
    result: parseJson<Record<string, unknown> | null>(row.result, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreateJobInput {
  id: string;
  postId: string;
  communityId: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  stage: string;
  message: string;
}

export function createJob(input: CreateJobInput): Job {
  const now = nowIso();
  db.prepare(
    `INSERT INTO jobs (id, post_id, community_id, type, status, progress, stage, message, error, result, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
  ).run(
    input.id,
    input.postId,
    input.communityId,
    input.type,
    input.status,
    input.progress,
    input.stage,
    input.message,
    now,
    now,
  );
  return getJob(input.id)!;
}

export function getJob(id: string): Job | null {
  const row = asRecord<JobRow>(db.prepare('SELECT * FROM jobs WHERE id = ?').get(id));
  return row ? mapJob(row) : null;
}

export interface UpdateJobPatch {
  status?: JobStatus;
  progress?: number;
  stage?: string;
  message?: string;
  error?: string | null;
  result?: Record<string, unknown> | null;
}

const JOB_COLUMNS: Record<keyof UpdateJobPatch, string> = {
  status: 'status',
  progress: 'progress',
  stage: 'stage',
  message: 'message',
  error: 'error',
  result: 'result',
};

export function updateJob(id: string, patch: UpdateJobPatch): Job | null {
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  for (const key of Object.keys(JOB_COLUMNS) as Array<keyof UpdateJobPatch>) {
    const value = patch[key];
    if (value === undefined) continue;
    sets.push(`${JOB_COLUMNS[key]} = ?`);
    if (key === 'result') {
      values.push(value === null ? null : JSON.stringify(value));
    } else {
      values.push((value ?? null) as string | number | null);
    }
  }
  sets.push('updated_at = ?');
  values.push(nowIso());
  db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return getJob(id);
}

export function getLatestJobForPost(postId: string): Job | null {
  const row = asRecord<JobRow>(
    db.prepare('SELECT * FROM jobs WHERE post_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(postId),
  );
  return row ? mapJob(row) : null;
}

/** После перезапуска сервера незавершённые задачи помечаются ошибкой. */
export function recoverInterruptedState(): void {
  const now = nowIso();
  db.prepare(
    `UPDATE jobs SET status = 'failed', stage = 'Ошибка',
       message = 'Задача прервана', error = ?, updated_at = ?
     WHERE status IN ('queued', 'running')`,
  ).run('Сервер был перезапущен во время генерации. Запустите генерацию ещё раз.', now);
  db.prepare(
    `UPDATE posts
     SET status = CASE WHEN images IS NOT NULL AND images <> '[]' THEN 'ready' ELSE 'draft' END,
         updated_at = ?
     WHERE status = 'generating'`,
  ).run(now);
  db.prepare(
    `UPDATE posts
     SET status = CASE WHEN images IS NOT NULL AND images <> '[]' THEN 'ready' ELSE 'draft' END,
         updated_at = ?
     WHERE status = 'publishing'`,
  ).run(now);
}
