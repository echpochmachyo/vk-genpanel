import type {
  BootstrapResponse,
  Community,
  ComfyTestResponse,
  InspectResult,
  Job,
  ModelsResponse,
  OpenAITestResult,
  Post,
  PostExifImage,
  PublicSettings,
  Workflow,
} from './types';
import type { VkProof } from './vkId';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers: { Accept: 'application/json' },
  };
  if (options.body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Не удалось связаться с сервером. Проверьте, что он запущен, и попробуйте ещё раз.');
  }

  const contentType = response.headers.get('content-type') || '';
  let data: unknown = null;
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const payload = data as { error?: { code?: string; message?: string; details?: unknown } } | null;
    throw new ApiError(
      response.status,
      payload?.error?.code || 'HTTP_ERROR',
      payload?.error?.message || `Сервер вернул ошибку ${response.status}.`,
      payload?.error?.details,
    );
  }

  return data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Произошла неизвестная ошибка.';
}

export interface SettingsUpdatePayload {
  textModel?: string;
  temperature?: number;
  demoMode?: boolean;
  comfyUrl?: string;
  comfyTimeoutSec?: number;
  openaiBaseUrl?: string;
  openaiApiKey?: string | null;
  clearOpenaiKey?: boolean;
}

export const api = {
  bootstrap: () => request<BootstrapResponse>('/bootstrap'),

  updateSettings: (payload: SettingsUpdatePayload) =>
    request<{ settings: PublicSettings }>('/settings', { method: 'PUT', body: payload }),
  testOpenAI: (payload: { baseUrl: string; apiKey?: string }) =>
    request<OpenAITestResult>('/settings/test/openai', { method: 'POST', body: payload }),
  testComfy: (payload: { comfyUrl?: string; timeoutSec?: number }) =>
    request<ComfyTestResponse>('/settings/test/comfy', { method: 'POST', body: payload }),
  getModels: (query?: string) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    params.set('limit', '60');
    return request<ModelsResponse>(`/settings/openai/models?${params.toString()}`);
  },

  startDemo: () =>
    request<{ settings: PublicSettings; community: Community }>('/demo/start', { method: 'POST' }),

  listCommunities: () => request<{ communities: Community[] }>('/communities'),
  startVkId: () => request<{ ticket: string; state: string; url: string }>('/communities/vk-id/start', { method: 'POST' }),
  renewVk: (proof?: VkProof) => request<{
    communities: Community[];
    results: { id: string; ok: boolean; message: string }[];
  }>('/communities/vk-id/refresh', { method: 'POST', body: { proof } }),
  managedGroups: (body: VkProof) => request<{
    selection: string | null;
    groups: { id: number; name: string; screenName: string; level: number | null }[];
  }>('/communities/vk-id/groups', { method: 'POST', body }),
  createCommunity: (payload: { query?: string; token?: { selection: string }; name?: string }) =>
    request<{ community: Community }>('/communities', { method: 'POST', body: payload }),
  updateCommunity: (id: string, payload: { defaultWorkflowId?: string | null; systemPrompt?: string | null }) =>
    request<{ community: Community }>(`/communities/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  updateCommunityToken: (id: string, token: { selection: string }, query?: string) =>
    request<{ community: Community }>(`/communities/${encodeURIComponent(id)}/token`, { method: 'PUT', body: { token, query } }),
  deleteCommunity: (id: string) =>
    request<{ ok: true }>(`/communities/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listPosts: (communityId: string) =>
    request<{ posts: Post[] }>(`/communities/${encodeURIComponent(communityId)}/posts`),
  createDraft: (communityId: string, body: { postText: string; imagePrompt: string }) =>
    request<{ post: Post; demoMode: boolean }>(`/communities/${encodeURIComponent(communityId)}/posts`, { method: 'POST', body }),
  generatePost: (
    communityId: string,
    payload: { topic: string; length: string; useSystemPrompt?: boolean; model?: string },
  ) =>
    request<{ post: Post; demoMode: boolean }>(`/communities/${encodeURIComponent(communityId)}/posts/generate`, {
      method: 'POST',
      body: payload,
    }),
  getPost: (postId: string) =>
    request<{ post: Post; job: Job | null }>(`/posts/${encodeURIComponent(postId)}`),
  updatePost: (
    postId: string,
    payload: { postText?: string; imagePrompt?: string; negativePrompt?: string; workflowId?: string | null },
  ) => request<{ post: Post }>(`/posts/${encodeURIComponent(postId)}`, { method: 'PATCH', body: payload }),
  deletePost: (postId: string) =>
    request<{ ok: true }>(`/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' }),
  getPostJob: (postId: string) =>
    request<{ job: Job | null; post: Post }>(`/posts/${encodeURIComponent(postId)}/job`),
  getPostExif: (postId: string) =>
    request<{ images: PostExifImage[] }>(`/posts/${encodeURIComponent(postId)}/exif`),
  clearPostExif: (postId: string) =>
    request<{ post: Post; images: PostExifImage[] }>(`/posts/${encodeURIComponent(postId)}/exif/clear`, {
      method: 'POST',
    }),
  generateImage: (
    postId: string,
    payload: { workflowId?: string | null; imagePrompt?: string; negativePrompt?: string },
  ) =>
    request<{ job: Job; post: Post }>(`/posts/${encodeURIComponent(postId)}/generate-image`, {
      method: 'POST',
      body: payload,
    }),
  publishPost: (postId: string, payload: { postText?: string }) =>
    request<{ post: Post; demoMode: boolean }>(`/posts/${encodeURIComponent(postId)}/publish`, {
      method: 'POST',
      body: payload,
    }),

  listWorkflows: () => request<{ workflows: Workflow[] }>('/workflows'),
  inspectWorkflow: (payload: {
    source: 'upload' | 'path';
    content?: string;
    fileName?: string;
    filePath?: string;
  }) => request<InspectResult>('/workflows/inspect', { method: 'POST', body: payload }),
  createWorkflow: (payload: {
    name: string;
    source: 'upload' | 'path';
    content?: string;
    fileName?: string;
    filePath?: string;
    promptNodeId: string;
    promptInput: string;
    negativeNodeId: string | null;
    negativeInput: string | null;
    isDefault?: boolean;
  }) => request<{ workflow: Workflow }>('/workflows', { method: 'POST', body: payload }),
  updateWorkflow: (
    id: string,
    payload: {
      name?: string;
      promptNodeId?: string;
      promptInput?: string;
      negativeNodeId?: string | null;
      negativeInput?: string | null;
    },
  ) => request<{ workflow: Workflow }>(`/workflows/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  setDefaultWorkflow: (id: string) =>
    request<{ workflow: Workflow; workflows: Workflow[] }>(`/workflows/${encodeURIComponent(id)}/default`, {
      method: 'POST',
    }),
  deleteWorkflow: (id: string) =>
    request<{ ok: true; nextDefaultId: string | null }>(`/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
