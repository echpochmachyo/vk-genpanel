import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import {
  applyWorkflowPrompt,
  chooseAutoBindings,
  inspectWorkflowObject,
  parseWorkflowJson,
  validateWorkflowBinding,
  type PromptBinding,
} from '../src/lib/workflow.js';

function apiWorkflow() {
  return {
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
      _meta: { title: 'Load Checkpoint' },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'a cat on a windowsill', clip: ['4', 1] },
      _meta: { title: 'Positive Prompt' },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'blurry, watermark', clip: ['4', 1] },
      _meta: { title: 'Negative Prompt' },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'GenPanel/post', images: ['8', 0] },
    },
  };
}

function uiWorkflow() {
  return {
    last_node_id: 9,
    nodes: [
      {
        id: 3,
        type: 'CLIPTextEncode',
        title: 'Positive Prompt',
        widgets_values: ['a cat on a windowsill'],
      },
      {
        id: 4,
        type: 'CLIPTextEncode',
        title: 'Negative Prompt',
        widgets_values: ['blurry, watermark'],
      },
      {
        id: 5,
        type: 'KSampler',
        widgets_values: [421337, 'randomize', 24, 6.5, 'dpmpp_2m', 'karras', 1],
      },
      {
        id: 6,
        type: 'CLIPTextEncode',
        title: 'Bypassed prompt',
        mode: 4,
        widgets_values: ['should be skipped'],
      },
      {
        id: 7,
        type: 'Note',
        widgets_values: { text: 'Заметка к графу', color: 'blue' },
      },
      {
        id: 8,
        type: 'SaveImage',
        widgets_values: ['GenPanel/post'],
      },
    ],
    links: [],
  };
}

function expectAppError(fn: () => unknown, code: string, status?: number): AppError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    if (status !== undefined) expect(appError.status).toBe(status);
    return appError;
  }
  throw new Error(`Ожидалась ошибка ${code}, но функция завершилась успешно`);
}

describe('inspectWorkflowObject', () => {
  it('распознаёт API-формат и собирает строковые входы узлов', () => {
    const inspected = inspectWorkflowObject(apiWorkflow());
    expect(inspected.format).toBe('api');
    expect(inspected.nodeCount).toBe(4);
    expect(inspected.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: '6', classType: 'CLIPTextEncode', title: 'Positive Prompt', inputName: 'text' }),
        expect.objectContaining({ id: '7', classType: 'CLIPTextEncode', title: 'Negative Prompt', inputName: 'text' }),
        expect.objectContaining({ id: '9', classType: 'SaveImage', inputName: 'filename_prefix' }),
      ]),
    );
    // Числовые и ссылочные входы не считаются текстовыми полями.
    expect(inspected.nodes.some((node) => node.id === '4' && node.inputName === 'ckpt_name')).toBe(true);
    expect(inspected.nodes.some((node) => node.id === '6' && node.inputName === 'clip')).toBe(false);
  });

  it('распознаёт UI-формат, индексирует виджеты и пропускает отключённые узлы', () => {
    const inspected = inspectWorkflowObject(uiWorkflow());
    expect(inspected.format).toBe('ui');
    expect(inspected.nodeCount).toBe(6);
    const ids = inspected.nodes.map((node) => `${node.id}:${node.inputName}`);
    expect(ids).toContain('3:0');
    expect(ids).toContain('4:0');
    expect(ids).toContain('5:1');
    expect(ids).toContain('7:text');
    expect(ids).not.toContain('6:0');
    expect(inspected.nodes.find((node) => node.id === '3' && node.inputName === '0')?.preview).toBe(
      'a cat on a windowsill',
    );
  });

  it('отклоняет пустой и нераспознанный JSON', () => {
    expectAppError(() => inspectWorkflowObject(null), 'WORKFLOW_INVALID', 400);
    expectAppError(() => inspectWorkflowObject([1, 2, 3]), 'WORKFLOW_INVALID', 400);
    expectAppError(() => inspectWorkflowObject({ hello: 'world' }), 'WORKFLOW_INVALID', 400);
  });

  it('обрезает длинный preview текста', () => {
    const longText = 'word '.repeat(40);
    const inspected = inspectWorkflowObject({
      nodes: [{ id: 1, type: 'CLIPTextEncode', widgets_values: [longText] }],
    });
    const preview = inspected.nodes[0].preview;
    expect(preview.endsWith('…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(72);
  });
});

describe('chooseAutoBindings', () => {
  it('для API-формата выбирает positive и negative CLIPTextEncode', () => {
    const auto = chooseAutoBindings(inspectWorkflowObject(apiWorkflow()));
    expect(auto.prompt).toMatchObject({ id: '6', inputName: 'text' });
    expect(auto.negative).toMatchObject({ id: '7', inputName: 'text' });
  });

  it('для UI-формата выбирает виджеты CLIPTextEncode по индексу', () => {
    const auto = chooseAutoBindings(inspectWorkflowObject(uiWorkflow()));
    expect(auto.prompt).toMatchObject({ id: '3', inputName: '0', classType: 'CLIPTextEncode' });
    expect(auto.negative).toMatchObject({ id: '4', inputName: '0', classType: 'CLIPTextEncode' });
  });

  it('не назначает один и тот же узел промптом и негативом', () => {
    const inspected = inspectWorkflowObject({
      '1': { class_type: 'CLIPTextEncode', inputs: { text: 'only prompt' } },
    });
    const auto = chooseAutoBindings(inspected);
    expect(auto.prompt).toMatchObject({ id: '1', inputName: 'text' });
    expect(auto.negative).toBeNull();
  });

  it('возвращает null, если текстовых полей нет', () => {
    const inspected = inspectWorkflowObject({
      '1': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
    });
    expect(chooseAutoBindings(inspected)).toEqual({ prompt: null, negative: null });
  });

  it('предпочитает узел с заголовком Negative для негативного промпта', () => {
    const inspected = inspectWorkflowObject({
      '1': { class_type: 'CLIPTextEncode', inputs: { text: 'first' }, _meta: { title: 'Positive' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: 'second' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: 'third' }, _meta: { title: 'Negative prompt' } },
    });
    const auto = chooseAutoBindings(inspected);
    expect(auto.prompt?.id).toBe('1');
    expect(auto.negative?.id).toBe('3');
  });
});

describe('validateWorkflowBinding', () => {
  const api = inspectWorkflowObject(apiWorkflow());

  it('принимает корректную привязку', () => {
    const binding: PromptBinding = {
      format: 'api',
      promptNodeId: '6',
      promptInput: 'text',
      negativeNodeId: '7',
      negativeInput: 'text',
    };
    expect(validateWorkflowBinding(api, binding).id).toBe('6');
  });

  it('сообщает об отсутствующем узле промпта', () => {
    const error = expectAppError(
      () => validateWorkflowBinding(api, { format: 'api', promptNodeId: '999', promptInput: 'text' }),
      'WORKFLOW_PROMPT_NODE_MISSING',
      400,
    );
    expect(error.message).toContain('999');
  });

  it('сообщает об отсутствующем узле негативного промпта', () => {
    expectAppError(
      () =>
        validateWorkflowBinding(api, {
          format: 'api',
          promptNodeId: '6',
          promptInput: 'text',
          negativeNodeId: '999',
          negativeInput: 'text',
        }),
      'WORKFLOW_NEGATIVE_NODE_MISSING',
      400,
    );
  });

  it('запрещает писать промпт и негатив в одно и то же поле', () => {
    expectAppError(
      () =>
        validateWorkflowBinding(api, {
          format: 'api',
          promptNodeId: '6',
          promptInput: 'text',
          negativeNodeId: '6',
          negativeInput: 'text',
        }),
      'WORKFLOW_NODES_CONFLICT',
      400,
    );
  });
});

describe('applyWorkflowPrompt', () => {
  it('подставляет промпты в API-формат, не изменяя исходный объект', () => {
    const source = apiWorkflow();
    const result = applyWorkflowPrompt(
      source,
      {
        format: 'api',
        promptNodeId: '6',
        promptInput: 'text',
        negativeNodeId: '7',
        negativeInput: 'text',
      },
      'new positive prompt',
      'new negative prompt',
    );

    expect((result['6'] as { inputs: { text: string } }).inputs.text).toBe('new positive prompt');
    expect((result['7'] as { inputs: { text: string } }).inputs.text).toBe('new negative prompt');
    // Нецелевые поля сохраняются.
    expect((result['4'] as { inputs: { ckpt_name: string } }).inputs.ckpt_name).toBe('sd_xl_base_1.0.safetensors');
    expect((result['9'] as { inputs: { filename_prefix: string } }).inputs.filename_prefix).toBe('GenPanel/post');
    // Исходник не мутирован.
    expect(source['6'].inputs.text).toBe('a cat on a windowsill');
    expect(source['7'].inputs.text).toBe('blurry, watermark');
    expect(result).not.toBe(source);
  });

  it('очищает негативный промпт, если он не передан', () => {
    const result = applyWorkflowPrompt(
      apiWorkflow(),
      { format: 'api', promptNodeId: '6', promptInput: 'text', negativeNodeId: '7', negativeInput: 'text' },
      'prompt',
    );
    expect((result['7'] as { inputs: { text: string } }).inputs.text).toBe('');
  });

  it('подставляет промпты в UI-формат по индексу виджета', () => {
    const source = uiWorkflow();
    const result = applyWorkflowPrompt(
      source,
      { format: 'ui', promptNodeId: '3', promptInput: '0', negativeNodeId: '4', negativeInput: '0' },
      'ui positive',
      'ui negative',
    );
    const nodes = result.nodes as Array<{ id: number; widgets_values: unknown }>;
    expect(nodes.find((node) => node.id === 3)?.widgets_values).toEqual(['ui positive']);
    expect(nodes.find((node) => node.id === 4)?.widgets_values).toEqual(['ui negative']);
    // Остальные виджеты KSampler не тронуты.
    expect(nodes.find((node) => node.id === 5)?.widgets_values).toEqual([
      421337, 'randomize', 24, 6.5, 'dpmpp_2m', 'karras', 1,
    ]);
    expect(source.nodes[0].widgets_values).toEqual(['a cat on a windowsill']);
  });

  it('поддерживает UI-формат с widgets_values в виде объекта', () => {
    const result = applyWorkflowPrompt(
      uiWorkflow(),
      { format: 'ui', promptNodeId: '7', promptInput: 'text' },
      'new note',
    );
    const nodes = result.nodes as Array<{ id: number; widgets_values: Record<string, unknown> }>;
    expect(nodes.find((node) => node.id === 7)?.widgets_values).toEqual({ text: 'new note', color: 'blue' });
  });

  it('возвращает ошибки для отсутствующих узлов и некорректного индекса', () => {
    expectAppError(
      () => applyWorkflowPrompt(apiWorkflow(), { format: 'api', promptNodeId: '42', promptInput: 'text' }, 'x'),
      'WORKFLOW_PROMPT_NODE_MISSING',
      400,
    );
    expectAppError(
      () =>
        applyWorkflowPrompt(
          uiWorkflow(),
          { format: 'ui', promptNodeId: '3', promptInput: '0', negativeNodeId: '4', negativeInput: '0' },
          'x',
          'y',
        ).nodes &&
        applyWorkflowPrompt(
          uiWorkflow(),
          { format: 'ui', promptNodeId: '3', promptInput: 'text' },
          'x',
        ),
      'WORKFLOW_PROMPT_NODE_MISSING',
      400,
    );
    expectAppError(
      () => applyWorkflowPrompt(uiWorkflow(), { format: 'ui', promptNodeId: '3', promptInput: '5' }, 'x'),
      'WORKFLOW_PROMPT_NODE_MISSING',
      400,
    );
    expectAppError(
      () => applyWorkflowPrompt('not a workflow', { format: 'api', promptNodeId: '6', promptInput: 'text' }, 'x'),
      'WORKFLOW_INVALID',
      400,
    );
  });

  it('не позволяет негативу затереть промпт в UI-формате через неверный индекс', () => {
    expectAppError(
      () =>
        applyWorkflowPrompt(
          uiWorkflow(),
          { format: 'ui', promptNodeId: '3', promptInput: '0', negativeNodeId: '4', negativeInput: '9' },
          'x',
          'y',
        ),
      'WORKFLOW_PROMPT_NODE_MISSING',
      400,
    );
  });
});

describe('parseWorkflowJson', () => {
  it('разбирает JSON с BOM', () => {
    expect(parseWorkflowJson('\uFEFF{"nodes":[]}')).toEqual({ nodes: [] });
  });

  it('отклоняет некорректный JSON', () => {
    expectAppError(() => parseWorkflowJson('{oops'), 'WORKFLOW_INVALID_JSON', 400);
  });

  it('отклоняет файл больше 5 МБ', () => {
    const huge = ' '.repeat(5 * 1024 * 1024 + 1);
    expectAppError(() => parseWorkflowJson(huge), 'WORKFLOW_TOO_LARGE', 413);
  });
});
