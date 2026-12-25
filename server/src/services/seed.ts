import fs from 'node:fs';
import { EXAMPLE_WORKFLOW_PATH } from '../config.js';
import {
  chooseAutoBindings,
  inspectWorkflowObject,
  readWorkflowFile,
} from '../lib/workflow.js';
import {
  createWorkflow,
  findWorkflowByFilePath,
  getAllDbSettings,
  listWorkflows,
  setDbSetting,
} from '../store.js';

const SEED_FLAG = 'seed_example_workflow_v1';

/**
 * Добавляет пример workflow при первом запуске. Пользователь может удалить его —
 * повторно пример не появится, потому что факт сидирования хранится в settings.
 */
export function seedExampleWorkflow(): void {
  const settings = getAllDbSettings();
  if (settings[SEED_FLAG] === '1') return;

  try {
    if (!fs.existsSync(EXAMPLE_WORKFLOW_PATH)) {
      console.warn(`[seed] Пример workflow не найден: ${EXAMPLE_WORKFLOW_PATH}`);
      return;
    }

    if (listWorkflows().length === 0 && !findWorkflowByFilePath(EXAMPLE_WORKFLOW_PATH)) {
      const { data } = readWorkflowFile(EXAMPLE_WORKFLOW_PATH);
      const inspected = inspectWorkflowObject(data);
      const auto = chooseAutoBindings(inspected);

      if (auto.prompt) {
        createWorkflow({
          id: 'example-sdxl-text2img',
          name: 'SDXL Text2Img (пример)',
          filePath: EXAMPLE_WORKFLOW_PATH,
          fileName: 'sdxl-text2img-api.json',
          managed: false,
          format: inspected.format,
          nodeCount: inspected.nodeCount,
          promptNodeId: auto.prompt.id,
          promptInput: auto.prompt.inputName,
          promptClassType: auto.prompt.classType,
          negativeNodeId: auto.negative?.id ?? null,
          negativeInput: auto.negative?.inputName ?? null,
          isDefault: true,
        });
        console.log('[seed] Добавлен пример workflow «SDXL Text2Img (пример)».');
      }
    }

    setDbSetting(SEED_FLAG, '1');
  } catch (error) {
    console.warn('[seed] Не удалось добавить пример workflow:', error);
  }
}
