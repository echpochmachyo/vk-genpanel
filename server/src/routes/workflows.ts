import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { WORKFLOWS_DIR } from '../config.js';
import { AppError } from '../errors.js';
import { asyncRoute, param, parseBody } from '../http.js';
import { newId } from '../lib/text.js';
import {
  chooseAutoBindings,
  inspectWorkflowObject,
  MAX_WORKFLOW_BYTES,
  parseWorkflowJson,
  readWorkflowFile,
  validateWorkflowBinding,
  type InspectedWorkflow,
  type PromptBinding,
  type WorkflowNodeCandidate,
} from '../lib/workflow.js';
import {
  createWorkflow,
  deleteWorkflow,
  findWorkflowByFilePath,
  getWorkflow,
  listWorkflows,
  setDefaultWorkflow,
  updateWorkflow,
} from '../store.js';
import type { Workflow } from '../types.js';

export const workflowsRouter = Router();

const contentSchema = z.union([z.string(), z.record(z.string(), z.unknown())]);

const inspectSchema = z.union([
  z.object({ source: z.literal('path'), filePath: z.string().min(1, 'Укажите путь к файлу workflow.').max(1000) }),
  z.object({
    source: z.literal('upload'),
    content: contentSchema,
    fileName: z.string().max(300).optional(),
  }),
]);

function flowNameFromFile(fileName: string): string {
  const base = path.basename(fileName.replace(/\\/g, '/')).replace(/\.json$/i, '').trim();
  if (!base) return 'Мой workflow';
  return base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').slice(0, 60) || 'Мой workflow';
}

function resolveUploadedData(content: string | Record<string, unknown>): { data: Record<string, unknown>; inspected: InspectedWorkflow } {
  let data: unknown;
  if (typeof content === 'string') {
    data = parseWorkflowJson(content);
  } else {
    if (Buffer.byteLength(JSON.stringify(content), 'utf8') > MAX_WORKFLOW_BYTES) {
      throw new AppError(413, 'WORKFLOW_TOO_LARGE', 'Файл workflow больше 5 МБ.');
    }
    data = content;
  }
  const inspected = inspectWorkflowObject(data);
  return { data: data as Record<string, unknown>, inspected };
}

function pickTextCandidateForNode(inspected: InspectedWorkflow, nodeId: string): WorkflowNodeCandidate | null {
  const candidates = inspected.nodes.filter((node) => node.id === String(nodeId));
  return (
    candidates.find((node) => /^text$/i.test(node.inputName)) ??
    candidates.find((node) => inspected.format === 'ui' || /TextEncode|CLIPTextEncode|PromptEncoder/i.test(node.classType)) ??
    candidates[0] ??
    null
  );
}

/* ------------------------------------------------------------------ */
/* Список и предпросмотр                                               */
/* ------------------------------------------------------------------ */

workflowsRouter.get('/', (_req, res) => {
  res.json({ workflows: listWorkflows() });
});

workflowsRouter.post(
  '/inspect',
  asyncRoute(async (req, res) => {
    const body = parseBody(inspectSchema, req);

    let inspected: InspectedWorkflow;
    let suggestedName: string;
    if (body.source === 'path') {
      const { resolvedPath, data } = readWorkflowFile(body.filePath);
      inspected = inspectWorkflowObject(data);
      suggestedName = flowNameFromFile(resolvedPath);
    } else {
      inspected = resolveUploadedData(body.content).inspected;
      suggestedName = flowNameFromFile(body.fileName || 'workflow.json');
    }

    const auto = chooseAutoBindings(inspected);
    res.json({
      inspection: inspected,
      suggestedName,
      auto,
    });
  }),
);

/* ------------------------------------------------------------------ */
/* Создание                                                            */
/* ------------------------------------------------------------------ */

const createSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название workflow.').max(80, 'Название слишком длинное (максимум 80 знаков).'),
  source: z.enum(['upload', 'path']),
  content: contentSchema.optional(),
  fileName: z.string().max(300).optional(),
  filePath: z.string().max(1000).optional(),
  promptNodeId: z.string().max(100).optional(),
  promptInput: z.string().max(100).optional(),
  negativeNodeId: z.string().max(100).nullable().optional(),
  negativeInput: z.string().max(100).nullable().optional(),
  isDefault: z.boolean().optional(),
});

workflowsRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const body = parseBody(createSchema, req);

    let inspected: InspectedWorkflow;
    let data: Record<string, unknown>;
    let storedFilePath: string;
    let storedFileName: string;
    let managed = false;

    if (body.source === 'path') {
      if (!body.filePath?.trim()) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Укажите путь к JSON-файлу workflow.');
      }
      const file = readWorkflowFile(body.filePath);
      const duplicate = findWorkflowByFilePath(file.resolvedPath);
      if (duplicate) {
        throw new AppError(409, 'WORKFLOW_EXISTS', `Этот файл уже добавлен в библиотеку как «${duplicate.name}».`);
      }
      data = file.data as Record<string, unknown>;
      inspected = inspectWorkflowObject(data);
      storedFilePath = file.resolvedPath;
      storedFileName = path.basename(file.resolvedPath);
    } else {
      if (body.content === undefined) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Не передан файл workflow.');
      }
      const resolved = resolveUploadedData(body.content);
      data = resolved.data;
      inspected = resolved.inspected;
      const rawName = path.basename((body.fileName || 'workflow.json').replace(/\\/g, '/'));
      storedFileName = /\.json$/i.test(rawName) ? rawName : `${rawName}.json`;
      const id = newId();
      storedFilePath = path.join(WORKFLOWS_DIR, `${id}.json`);
      storedFileName = storedFileName.slice(0, 120);
      managed = true;
      fs.mkdirSync(WORKFLOWS_DIR, { recursive: true });
      fs.writeFileSync(storedFilePath, JSON.stringify(data, null, 2), { encoding: 'utf8', flag: 'wx' });
      let workflow;
      try {
        workflow = createWorkflowFromInspected(id);
      } catch (error) {
        try {
          fs.unlinkSync(storedFilePath);
        } catch {
          // ignore
        }
        throw error;
      }
      res.status(201).json({ workflow });
      return;
    }

    const id = newId();
    const workflow = createWorkflowFromInspected(id);
    res.status(201).json({ workflow });

    function createWorkflowFromInspected(workflowId: string): Workflow {
      const auto = chooseAutoBindings(inspected);
      const promptNodeId = body.promptNodeId?.trim();
      const promptInput = body.promptInput?.trim();
      const promptCandidate =
        promptNodeId && promptInput
          ? inspected.nodes.find((node) => node.id === promptNodeId && node.inputName === promptInput)
          : auto.prompt;

      if (!promptCandidate) {
        throw new AppError(
          400,
          'WORKFLOW_PROMPT_NODE_MISSING',
          'Не удалось определить узел с промптом. Выберите узел и поле вручную.',
        );
      }

      let negativeNodeId: string | null = null;
      let negativeInput: string | null = null;
      let negativeCandidate: WorkflowNodeCandidate | null = null;

      if (body.negativeNodeId === null || body.negativeNodeId === '') {
        // Пользователь явно отключил негативный промпт.
      } else if (typeof body.negativeNodeId === 'string') {
        negativeNodeId = body.negativeNodeId.trim();
        negativeInput = body.negativeInput?.trim() || pickTextCandidateForNode(inspected, negativeNodeId)?.inputName || null;
        negativeCandidate = negativeNodeId && negativeInput
          ? inspected.nodes.find((node) => node.id === negativeNodeId && node.inputName === negativeInput) ?? null
          : null;
      } else if (auto.negative) {
        negativeCandidate = auto.negative;
        negativeNodeId = auto.negative.id;
        negativeInput = auto.negative.inputName;
      }

      const binding: PromptBinding = {
        format: inspected.format,
        promptNodeId: promptCandidate.id,
        promptInput: promptCandidate.inputName,
        negativeNodeId,
        negativeInput,
      };
      const validPrompt = validateWorkflowBinding(inspected, binding);

      return createWorkflow({
        id: workflowId,
        name: body.name,
        filePath: storedFilePath,
        fileName: storedFileName,
        managed,
        format: inspected.format,
        nodeCount: inspected.nodeCount,
        promptNodeId: validPrompt.id,
        promptInput: validPrompt.inputName,
        promptClassType: validPrompt.classType,
        negativeNodeId,
        negativeInput,
        isDefault: body.isDefault ?? false,
      });
    }
  }),
);

/* ------------------------------------------------------------------ */
/* Изменение, выбор по умолчанию, удаление                             */
/* ------------------------------------------------------------------ */

const patchSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название workflow.').max(80, 'Название слишком длинное (максимум 80 знаков).').optional(),
  promptNodeId: z.string().max(100).optional(),
  promptInput: z.string().max(100).optional(),
  negativeNodeId: z.string().max(100).nullable().optional(),
  negativeInput: z.string().max(100).nullable().optional(),
});

workflowsRouter.patch('/:id', (req, res) => {
  const id = param(req, 'id');
  const existing = getWorkflow(id);
  if (!existing) throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Workflow не найден.');
  const body = parseBody(patchSchema, req);

  const patch: Parameters<typeof updateWorkflow>[1] = {};
  if (body.name !== undefined) patch.name = body.name;

  const bindingTouched =
    body.promptNodeId !== undefined ||
    body.promptInput !== undefined ||
    body.negativeNodeId !== undefined ||
    body.negativeInput !== undefined;

  if (bindingTouched) {
    if ((body.promptNodeId !== undefined) !== (body.promptInput !== undefined)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Укажите и узел, и поле промпта.');
    }
    let inspected: InspectedWorkflow;
    let data: unknown;
    try {
      const file = readWorkflowFile(existing.filePath);
      data = file.data;
      inspected = inspectWorkflowObject(data);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(400, 'WORKFLOW_FILE_NOT_FOUND', 'Не удалось прочитать файл workflow. Проверьте, что он существует.');
    }

    const promptNodeId = body.promptNodeId ?? existing.promptNodeId;
    const promptInput = body.promptInput ?? existing.promptInput;
    const promptCandidate = inspected.nodes.find((node) => node.id === promptNodeId && node.inputName === promptInput);
    if (!promptCandidate) {
      throw new AppError(400, 'WORKFLOW_PROMPT_NODE_MISSING', 'В workflow не найден выбранный текстовый узел для промпта.');
    }

    let negativeNodeId: string | null;
    let negativeInput: string | null;
    if (body.negativeNodeId === undefined) {
      negativeNodeId = existing.negativeNodeId;
      negativeInput = body.negativeInput !== undefined ? body.negativeInput : existing.negativeInput;
    } else if (body.negativeNodeId === null || body.negativeNodeId === '') {
      negativeNodeId = null;
      negativeInput = null;
    } else {
      negativeNodeId = body.negativeNodeId.trim();
      if (!negativeNodeId) {
        negativeNodeId = null;
        negativeInput = null;
      } else {
        negativeInput =
          body.negativeInput?.trim() ||
          (negativeNodeId === existing.negativeNodeId ? existing.negativeInput : null) ||
          pickTextCandidateForNode(inspected, negativeNodeId)?.inputName ||
          null;
      }
    }

    const binding: PromptBinding = {
      format: inspected.format,
      promptNodeId: promptCandidate.id,
      promptInput: promptCandidate.inputName,
      negativeNodeId,
      negativeInput,
    };
    validateWorkflowBinding(inspected, binding);

    patch.promptNodeId = promptCandidate.id;
    patch.promptInput = promptCandidate.inputName;
    patch.promptClassType = promptCandidate.classType;
    patch.negativeNodeId = negativeNodeId;
    patch.negativeInput = negativeInput;
  }

  const workflow = updateWorkflow(id, patch);
  res.json({ workflow });
});

workflowsRouter.post('/:id/default', (req, res) => {
  const workflow = setDefaultWorkflow(param(req, 'id'));
  if (!workflow) throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Workflow не найден.');
  res.json({ workflow, workflows: listWorkflows() });
});

workflowsRouter.delete('/:id', (req, res) => {
  const id = param(req, 'id');
  if (!getWorkflow(id)) throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Workflow не найден.');
  const { deleted, nextDefaultId } = deleteWorkflow(id);
  if (deleted?.managed) {
    try {
      fs.unlinkSync(deleted.filePath);
    } catch {
      // Файл мог быть уже удалён вручную.
    }
  }
  res.json({ ok: true, nextDefaultId });
});
