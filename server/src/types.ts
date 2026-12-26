export type PostStatus = 'draft' | 'generating' | 'ready' | 'publishing' | 'published';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type JobType = 'image';

export interface PostImage {
  url: string;
  file: string;
  width?: number | null;
  height?: number | null;
  originalFilename?: string;
}

export interface Community {
  id: string;
  name: string;
  screenName: string;
  vkGroupId: number;
  ownerId: number;
  avatarUrl: string | null;
  color: string;
  isDemo: boolean;
  tokenHint: string | null;
  vkExpiresAt: number | null;
  vkCanRefresh: boolean;
  defaultWorkflowId: string | null;
  systemPrompt: string | null;
  createdAt: string;
}

export interface RawCommunity extends Community {
  tokenEncrypted: string;
}

export interface Workflow {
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
  createdAt: string;
}

export interface Post {
  id: string;
  communityId: string;
  topic: string;
  length: string;
  /** true — пост сгенерирован с системным промптом из настроек; false — в обход него. */
  useSystemPrompt: boolean;
  model: string;
  postText: string;
  imagePrompt: string;
  negativePrompt: string;
  workflowId: string | null;
  workflowName: string | null;
  images: PostImage[];
  status: PostStatus;
  vkPostId: number | null;
  vkPostUrl: string | null;
  publishedAt: string | null;
  publishError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Job {
  id: string;
  postId: string;
  communityId: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  stage: string;
  message: string;
  error: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
