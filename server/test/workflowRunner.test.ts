import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { prepareWorkflowRun } from '../src/services/workflowRunner.js';
import type { Workflow } from '../src/types.js';

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: 'w1',
    name: 'Тестовый workflow',
    filePath: 'workflows/test.json',
    fileName: 'test.json',
    managed: true,
    format: 'api',
    nodeCount: 3,
    promptNodeId: '6',
    promptInput: 'text',
    promptClassType: 'CLIPTextEncode',
    negativeNodeId: null,
    negativeInput: null,
    isDefault: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('prepareWorkflowRun', () => {
  it('отклоняет workflow в UI-формате до чтения файла', () => {
    const workflow = makeWorkflow({ format: 'ui', filePath: 'которого-не-существует.json' });

    try {
      prepareWorkflowRun(workflow, 'кот в шляпе', 'текст на картинке');
      throw new Error('Ожидалась ошибка WORKFLOW_FORMAT_UNSUPPORTED');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('WORKFLOW_FORMAT_UNSUPPORTED');
      expect(appError.status).toBe(400);
      expect(appError.message).toContain('UI-формате');
      expect(appError.message).toContain('File → Export (API)');
      expect(appError.message).toContain(workflow.name);
    }
  });

  it('для API-формата читает файл и даёт ошибку, только если файл недоступен', () => {
    const workflow = makeWorkflow({ filePath: 'не-существует/api.json' });

    try {
      prepareWorkflowRun(workflow, 'промпт', 'негатив');
      throw new Error('Ожидалась ошибка WORKFLOW_FILE_UNAVAILABLE');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('WORKFLOW_FILE_UNAVAILABLE');
      expect(appError.status).toBe(400);
    }
  });
});
