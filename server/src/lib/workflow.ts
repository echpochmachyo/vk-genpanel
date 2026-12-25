import fs from 'node:fs';
import path from 'node:path';
import { AppError, isAppError } from '../errors.js';

export type WorkflowFormat = 'api' | 'ui';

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

export interface PromptBinding {
  format: WorkflowFormat;
  promptNodeId: string;
  promptInput: string;
  negativeNodeId?: string | null;
  negativeInput?: string | null;
}

export interface AutoBindings {
  prompt: WorkflowNodeCandidate | null;
  negative: WorkflowNodeCandidate | null;
}

export const MAX_WORKFLOW_BYTES = 5 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function previewOf(text: string, max = 72): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + '…';
}

export function inspectWorkflowObject(data: unknown): InspectedWorkflow {
  if (!isRecord(data)) {
    throw new AppError(
      400,
      'WORKFLOW_INVALID',
      'Workflow должен быть JSON-объектом. Экспортируйте граф из ComfyUI в формате API (File → Export (API)) или обычным экспортом.',
    );
  }

  // UI-формат ComfyUI: { nodes: [...], links: [...], ... }
  if (Array.isArray(data.nodes)) {
    const nodes: WorkflowNodeCandidate[] = [];
    for (const rawNode of data.nodes) {
      if (!isRecord(rawNode)) continue;
      if (rawNode.mode === 2 || rawNode.mode === 4) continue; // muted / bypassed
      const id = rawNode.id === undefined || rawNode.id === null ? '' : String(rawNode.id);
      if (!id) continue;
      const classType = String(rawNode.type ?? rawNode.class_type ?? 'Node');
      const title = typeof rawNode.title === 'string' && rawNode.title.trim() ? rawNode.title.trim() : undefined;
      const widgets = rawNode.widgets_values;
      if (Array.isArray(widgets)) {
        widgets.forEach((value, index) => {
          if (typeof value === 'string' && value.trim()) {
            nodes.push({
              id,
              classType,
              title,
              inputName: String(index),
              preview: previewOf(value),
            });
          }
        });
      } else if (isRecord(widgets)) {
        for (const [key, value] of Object.entries(widgets)) {
          if (typeof value === 'string' && value.trim()) {
            nodes.push({
              id,
              classType,
              title,
              inputName: key,
              preview: previewOf(value),
            });
          }
        }
      }
    }
    return { format: 'ui', nodeCount: data.nodes.length, nodes };
  }

  // API-формат ComfyUI: { "6": { class_type, inputs: { text: "..." }, _meta }, ... }
  const entries = Object.entries(data).filter(
    (entry): entry is [string, Record<string, unknown>] =>
      isRecord(entry[1]) && typeof entry[1].class_type === 'string' && isRecord(entry[1].inputs),
  );

  if (entries.length === 0) {
    throw new AppError(
      400,
      'WORKFLOW_INVALID',
      'Не удалось распознать workflow. Нужен JSON, экспортированный из ComfyUI: формат API (File → Export (API)) или UI-формат с массивом nodes.',
    );
  }

  const nodes: WorkflowNodeCandidate[] = [];
  for (const [id, node] of entries) {
    const classType = String(node.class_type);
    const meta = isRecord(node._meta) ? node._meta : null;
    const title = meta && typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : undefined;
    const inputs = node.inputs as Record<string, unknown>;
    for (const [inputName, value] of Object.entries(inputs)) {
      if (typeof value === 'string' && value.trim()) {
        nodes.push({
          id,
          classType,
          title,
          inputName,
          preview: previewOf(value),
        });
      }
    }
  }

  return { format: 'api', nodeCount: entries.length, nodes };
}

function isClipEncode(candidate: WorkflowNodeCandidate): boolean {
  return /CLIPTextEncode|TextEncode|PromptEncoder/i.test(candidate.classType);
}

function isNegativeTitle(candidate: WorkflowNodeCandidate): boolean {
  return /negative|негатив/i.test(candidate.title ?? '');
}

export function chooseAutoBindings(inspected: InspectedWorkflow): AutoBindings {
  const nodes = inspected.nodes;
  const textLike = (c: WorkflowNodeCandidate) => inspected.format === 'ui' || /^text$/i.test(c.inputName);
  const prompt =
    nodes.find((c) => isClipEncode(c) && /^text$/i.test(c.inputName) && !isNegativeTitle(c)) ??
    nodes.find((c) => isClipEncode(c) && /^text$/i.test(c.inputName)) ??
    nodes.find((c) => isClipEncode(c) && textLike(c) && !isNegativeTitle(c)) ??
    nodes.find((c) => isClipEncode(c) && textLike(c)) ??
    nodes.find((c) => /^text$/i.test(c.inputName) && !isNegativeTitle(c)) ??
    nodes.find((c) => /^text$/i.test(c.inputName)) ??
    nodes[0] ??
    null;

  if (!prompt) return { prompt: null, negative: null };

  const others = nodes.filter((c) => {
    if (c.id === prompt.id && c.inputName === prompt.inputName) return false;
    if (!textLike(c)) return false;
    return isClipEncode(c) || (/^text$/i.test(c.inputName) && Boolean(c.title));
  });

  const negative =
    others.find((c) => isClipEncode(c) && isNegativeTitle(c)) ??
    others.find((c) => isClipEncode(c)) ??
    null;

  return { prompt, negative };
}

export function bindingFromWorkflow(workflow: {
  format: string;
  promptNodeId: string;
  promptInput: string;
  negativeNodeId?: string | null;
  negativeInput?: string | null;
}): PromptBinding {
  return {
    format: workflow.format === 'ui' ? 'ui' : 'api',
    promptNodeId: workflow.promptNodeId,
    promptInput: workflow.promptInput,
    negativeNodeId: workflow.negativeNodeId || null,
    negativeInput: workflow.negativeInput || null,
  };
}

function findCandidate(
  inspected: InspectedWorkflow,
  nodeId: string,
  inputName: string | undefined,
): WorkflowNodeCandidate | undefined {
  return inspected.nodes.find(
    (c) => c.id === String(nodeId) && (inputName === undefined || inputName === '' || c.inputName === String(inputName)),
  );
}

/**
 * Проверяет, что выбранные узлы действительно содержат строковый вход,
 * в который можно подставить промпт.
 */
export function validateWorkflowBinding(inspected: InspectedWorkflow, binding: PromptBinding): WorkflowNodeCandidate {
  const promptCandidate = findCandidate(inspected, binding.promptNodeId, binding.promptInput);
  if (!promptCandidate) {
    throw new AppError(
      400,
      'WORKFLOW_PROMPT_NODE_MISSING',
      `В workflow не найден текстовый узел для промпта (узел ${binding.promptNodeId}, поле «${binding.promptInput}»). Откройте workflow в библиотеке и выберите узел заново.`,
    );
  }
  if (binding.negativeNodeId) {
    const negativeCandidate = findCandidate(inspected, binding.negativeNodeId, binding.negativeInput ?? undefined);
    if (!negativeCandidate) {
      throw new AppError(
        400,
        'WORKFLOW_NEGATIVE_NODE_MISSING',
        `В workflow не найден текстовый узел для негативного промпта (узел ${binding.negativeNodeId}). Откройте workflow в библиотеке и выберите узел заново.`,
      );
    }
    if (
      negativeCandidate.id === promptCandidate.id &&
      negativeCandidate.inputName === promptCandidate.inputName
    ) {
      throw new AppError(
        400,
        'WORKFLOW_NODES_CONFLICT',
        'Промпт и негативный промпт не могут записываться в одно и то же поле одного узла.',
      );
    }
  }
  return promptCandidate;
}

/** Подставляет промпты в копию workflow, не изменяя исходный объект. */
export function applyWorkflowPrompt(
  data: unknown,
  binding: PromptBinding,
  prompt: string,
  negativePrompt?: string,
): Record<string, unknown> {
  if (!isRecord(data)) {
    throw new AppError(400, 'WORKFLOW_INVALID', 'Workflow должен быть JSON-объектом.');
  }
  const copy = structuredClone(data) as Record<string, unknown>;

  if (binding.format === 'api' || !Array.isArray(copy.nodes)) {
    // API-формат
    const promptNode = copy[binding.promptNodeId];
    if (!isRecord(promptNode) || !isRecord(promptNode.inputs)) {
      throw new AppError(
        400,
        'WORKFLOW_PROMPT_NODE_MISSING',
        `В workflow не найден узел ${binding.promptNodeId} для промпта.`,
      );
    }
    promptNode.inputs[binding.promptInput] = prompt;

    if (binding.negativeNodeId) {
      const negativeNode = copy[binding.negativeNodeId];
      if (!isRecord(negativeNode) || !isRecord(negativeNode.inputs)) {
        throw new AppError(
          400,
          'WORKFLOW_NEGATIVE_NODE_MISSING',
          `В workflow не найден узел ${binding.negativeNodeId} для негативного промпта.`,
        );
      }
      negativeNode.inputs[binding.negativeInput || 'text'] = negativePrompt ?? '';
    }
    return copy;
  }

  // UI-формат
  const nodes = copy.nodes as unknown[];
  const applyToUiNode = (nodeId: string, inputName: string, value: string) => {
    const node = nodes.find((n) => isRecord(n) && String(n.id) === String(nodeId));
    if (!isRecord(node)) {
      throw new AppError(400, 'WORKFLOW_PROMPT_NODE_MISSING', `В workflow не найден узел ${nodeId}.`);
    }
    const widgets = node.widgets_values;
    if (Array.isArray(widgets)) {
      if (!/^\d+$/.test(String(inputName))) {
        throw new AppError(
          400,
          'WORKFLOW_PROMPT_NODE_MISSING',
          `Для UI-формата workflow поле узла ${nodeId} должно задаваться индексом виджета.`,
        );
      }
      const index = Number.parseInt(String(inputName), 10);
      if (index < 0 || index >= widgets.length) {
        throw new AppError(400, 'WORKFLOW_PROMPT_NODE_MISSING', `В узле ${nodeId} нет виджета с индексом ${index}.`);
      }
      widgets[index] = value;
    } else if (isRecord(widgets)) {
      if (!(inputName in widgets)) {
        throw new AppError(400, 'WORKFLOW_PROMPT_NODE_MISSING', `В узле ${nodeId} нет поля «${inputName}».`);
      }
      widgets[inputName] = value;
    } else {
      throw new AppError(400, 'WORKFLOW_PROMPT_NODE_MISSING', `Узел ${nodeId} не содержит текстовых виджетов.`);
    }
  };

  applyToUiNode(binding.promptNodeId, binding.promptInput, prompt);
  if (binding.negativeNodeId) {
    applyToUiNode(binding.negativeNodeId, binding.negativeInput || '0', negativePrompt ?? '');
  }
  return copy;
}

export function parseWorkflowJson(content: string): unknown {
  if (Buffer.byteLength(content, 'utf8') > MAX_WORKFLOW_BYTES) {
    throw new AppError(413, 'WORKFLOW_TOO_LARGE', 'Файл workflow больше 5 МБ.');
  }
  try {
    return JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    throw new AppError(400, 'WORKFLOW_INVALID_JSON', 'Файл не является корректным JSON.');
  }
}

export function resolveWorkflowFilePath(filePath: string): string {
  const resolved = path.resolve(filePath.trim());
  if (!/\.json$/i.test(resolved)) {
    throw new AppError(400, 'WORKFLOW_INVALID', 'Укажите путь к JSON-файлу workflow.');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new AppError(400, 'WORKFLOW_FILE_NOT_FOUND', `Файл workflow не найден: ${resolved}`);
  }
  if (!stat.isFile()) {
    throw new AppError(400, 'WORKFLOW_INVALID', `Путь не является файлом: ${resolved}`);
  }
  if (stat.size > MAX_WORKFLOW_BYTES) {
    throw new AppError(413, 'WORKFLOW_TOO_LARGE', 'Файл workflow больше 5 МБ.');
  }
  return resolved;
}

export function readWorkflowFile(filePath: string): { resolvedPath: string; data: unknown } {
  let resolvedPath: string;
  try {
    resolvedPath = resolveWorkflowFilePath(filePath);
  } catch (error) {
    if (isAppError(error)) throw error;
    throw new AppError(400, 'WORKFLOW_FILE_NOT_FOUND', 'Не удалось прочитать файл workflow.');
  }
  let content: string;
  try {
    content = fs.readFileSync(resolvedPath, 'utf8');
  } catch {
    throw new AppError(400, 'WORKFLOW_FILE_NOT_FOUND', `Не удалось прочитать файл workflow: ${resolvedPath}`);
  }
  return { resolvedPath, data: parseWorkflowJson(content) };
}

export function inspectWorkflowFile(filePath: string): InspectedWorkflow {
  const { data } = readWorkflowFile(filePath);
  return inspectWorkflowObject(data);
}

export function inspectWorkflowContent(content: string): InspectedWorkflow {
  return inspectWorkflowObject(parseWorkflowJson(content));
}

export function workflowFileExists(filePath: string): boolean {
  try {
    return fs.statSync(path.resolve(filePath)).isFile();
  } catch {
    return false;
  }
}
