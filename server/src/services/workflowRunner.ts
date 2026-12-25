import { AppError, isAppError } from '../errors.js';
import {
  applyWorkflowPrompt,
  bindingFromWorkflow,
  inspectWorkflowObject,
  readWorkflowFile,
  validateWorkflowBinding,
} from '../lib/workflow.js';
import type { Workflow } from '../types.js';

/**
 * Читает файл workflow, проверяет привязку промпта и возвращает копию графа
 * с подставленными промптами — готовую для отправки в ComfyUI через HTTP API
 * (`POST /prompt` принимает только API-формат).
 */
export function prepareWorkflowRun(
  workflow: Workflow,
  prompt: string,
  negativePrompt: string,
): Record<string, unknown> {
  if (workflow.format === 'ui') {
    throw new AppError(
      400,
      'WORKFLOW_FORMAT_UNSUPPORTED',
      `Workflow «${workflow.name}» сохранён в UI-формате ComfyUI. Для генерации через HTTP API нужен API-формат: откройте граф в ComfyUI, выберите File → Export (API) и загрузите новый файл в библиотеку workflow.`,
    );
  }

  let data: unknown;
  try {
    data = readWorkflowFile(workflow.filePath).data;
  } catch (error) {
    const message = isAppError(error) ? error.message : 'Не удалось прочитать файл workflow.';
    throw new AppError(
      400,
      'WORKFLOW_FILE_UNAVAILABLE',
      `Workflow «${workflow.name}»: ${message} Проверьте файл в библиотеке workflow.`,
    );
  }

  try {
    const inspected = inspectWorkflowObject(data);
    const binding = bindingFromWorkflow(workflow);
    validateWorkflowBinding(inspected, binding);
    return applyWorkflowPrompt(data, binding, prompt, negativePrompt);
  } catch (error) {
    const message = isAppError(error) ? error.message : 'Не удалось подготовить workflow.';
    throw new AppError(
      400,
      'WORKFLOW_INVALID',
      `Workflow «${workflow.name}»: ${message}`,
    );
  }
}
