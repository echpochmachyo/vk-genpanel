export type PostStatus = 'draft' | 'generating' | 'ready' | 'publishing' | 'published';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type JobType = 'image';
export type WorkflowFormat = 'api' | 'ui';

export interface PublicSettings {
  openaiBaseUrl: string;
  openaiKeySet: boolean;
  openaiKeyHint: string | null;
  textModel: string;
  temperature: number;
  demoMode: boolean;
  /** Встроенный системный промпт — для кнопки сброса. */
  defaultSystemPrompt: string;
  comfyUrl: string;
  comfyTimeoutSec: number;
  vkApiVersion: string;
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
  systemPrompt: string | null;
  defaultWorkflowId: string | null;
  createdAt: string;
}

export interface Workflow {
  id: string;
  name: string;
  filePath: string;
  fileName: string;
  managed: boolean;
  format: WorkflowFormat;
  nodeCount: number;
  promptNodeId: string;
  promptInput: string;
  promptClassType: string;
  negativeNodeId: string | null;
  negativeInput: string | null;
  isDefault: boolean;
  createdAt: string;
}

export interface PostImage {
  url: string;
  file: string;
  width?: number | null;
  height?: number | null;
  originalFilename?: string;
}

export interface Post {
  id: string;
  communityId: string;
  topic: string;
  length: string;
  /** false — пост создан в обход системного промпта. */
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

export interface WorkflowNodeCandidate {
  id: string;
  classType: string;
  title?: string;
  inputName: string;
  preview: string;
}

export interface InspectedWorkflow {
  format: WorkflowFormat;
  nodeCount: number;
  nodes: WorkflowNodeCandidate[];
}

export interface AutoBindings {
  prompt: WorkflowNodeCandidate | null;
  negative: WorkflowNodeCandidate | null;
}

export interface InspectResult {
  inspection: InspectedWorkflow;
  suggestedName: string;
  auto: AutoBindings;
}

export interface BootstrapResponse {
  settings: PublicSettings;
  communities: Community[];
  workflows: Workflow[];
  defaultWorkflowId: string | null;
  demoCommunity: Community | null;
}

export interface ModelInfo {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
}

export interface ModelsResponse {
  models: ModelInfo[];
  total: number;
  defaultModel: string;
  warning?: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
  version?: string;
}

export interface OpenAITestResult {
  ok: boolean;
  message: string;
  models: ModelInfo[];
}

export interface ComfyTestResponse {
  ok: boolean;
  server: TestResult;
  comfyUrl: string;
}

/* ------------------------------------------------------------------ */
/* EXIF и метаданные изображений                                       */
/* ------------------------------------------------------------------ */

export type ExifGroup = 'image' | 'exif' | 'gps' | 'xmp' | 'iptc' | 'text' | 'other';
export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'unknown';

export interface ExifField {
  group: ExifGroup;
  label: string;
  value: string;
}

export interface ExifReport {
  format: ImageFormat;
  mime: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  metadataBytes: number;
  hasMetadata: boolean;
  groups: ExifGroup[];
  fields: ExifField[];
}

export interface PostExifImage {
  index: number;
  url: string;
  originalFilename: string | null;
  report: ExifReport;
}
