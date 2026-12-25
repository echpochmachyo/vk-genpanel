import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileJson,
  FolderOpen,
  Info,
  Layers,
  Save,
  Upload,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import type { InspectResult, Workflow, WorkflowNodeCandidate } from '../types';
import { cx } from '../utils';
import { Modal } from './Modal';
import { Badge, Callout, Spinner } from './ui';

interface WorkflowModalProps {
  mode: 'add' | 'edit';
  workflow?: Workflow;
  onClose: () => void;
  onSaved: (workflow: Workflow, created: boolean) => void;
}

function encodeCandidate(candidate: Pick<WorkflowNodeCandidate, 'id' | 'inputName'>): string {
  return JSON.stringify([candidate.id, candidate.inputName]);
}

function decodeCandidate(value: string): { id: string; inputName: string } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return { id: parsed[0], inputName: parsed[1] };
    }
  } catch {
    // ignore
  }
  return null;
}

export function WorkflowModal({ mode, workflow, onClose, onSaved }: WorkflowModalProps) {
  const isEdit = mode === 'edit';
  const [source, setSource] = useState<'upload' | 'path'>('upload');
  const [fileContent, setFileContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [filePath, setFilePath] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const [inspectResult, setInspectResult] = useState<InspectResult | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [name, setName] = useState(isEdit && workflow ? workflow.name : '');
  const [promptValue, setPromptValue] = useState('');
  const [negativeValue, setNegativeValue] = useState('');
  const [makeDefault, setMakeDefault] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const applyResult = (result: InspectResult, preset?: { name?: string; workflow?: Workflow }) => {
    setName(preset?.name ?? result.suggestedName);
    const nodes = result.inspection.nodes;
    const findNode = (id: string | null | undefined, input: string | null | undefined) =>
      id && input !== null && input !== undefined
        ? nodes.find((node) => node.id === id && node.inputName === input)
        : undefined;

    if (preset?.workflow) {
      const existingPrompt = findNode(preset.workflow.promptNodeId, preset.workflow.promptInput);
      const existingNegative = findNode(preset.workflow.negativeNodeId, preset.workflow.negativeInput);
      const prompt = existingPrompt ?? result.auto.prompt;
      setPromptValue(prompt ? encodeCandidate(prompt) : '');
      if (preset.workflow.negativeNodeId) {
        const negative = existingNegative ?? null;
        setNegativeValue(negative && prompt && encodeCandidate(negative) !== (prompt ? encodeCandidate(prompt) : '') ? encodeCandidate(negative) : '');
      } else {
        setNegativeValue('');
      }
      return;
    }

    setPromptValue(result.auto.prompt ? encodeCandidate(result.auto.prompt) : '');
    setNegativeValue(result.auto.negative ? encodeCandidate(result.auto.negative) : '');
  };

  async function runInspection(payload: {
    source: 'upload' | 'path';
    content?: string;
    fileName?: string;
    filePath?: string;
  }): Promise<InspectResult | null> {
    setInspecting(true);
    setInspectError(null);
    setError(null);
    try {
      const result = await api.inspectWorkflow(payload);
      setInspectResult(result);
      return result;
    } catch (err) {
      setInspectResult(null);
      setInspectError(errorMessage(err));
      return null;
    } finally {
      setInspecting(false);
    }
  }

  useEffect(() => {
    if (!isEdit || !workflow) return;
    void (async () => {
      const result = await runInspection({ source: 'path', filePath: workflow.filePath });
      if (result) applyResult(result, { name: workflow.name, workflow });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleFile(file: File) {
    setError(null);
    setInspectError(null);
    if (!/\.json$/i.test(file.name)) {
      setInspectError('Нужен файл с расширением .json — экспорт workflow из ComfyUI.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setInspectError('Файл больше 5 МБ — это не похоже на экспорт workflow.');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setInspectError('Не удалось прочитать файл. Попробуйте выбрать его ещё раз.');
      return;
    }
    setFileContent(text);
    setFileName(file.name);
    setInspectResult(null);
    const result = await runInspection({ source: 'upload', content: text, fileName: file.name });
    if (result) applyResult(result);
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  }

  function switchSource(next: 'upload' | 'path') {
    if (next === source) return;
    setSource(next);
    setInspectResult(null);
    setInspectError(null);
    setError(null);
    setFileContent('');
    setFileName('');
    setFilePath('');
    setPromptValue('');
    setNegativeValue('');
    setName('');
  }

  async function checkPath() {
    if (!filePath.trim() || inspecting) return;
    const result = await runInspection({ source: 'path', filePath: filePath.trim() });
    if (result) applyResult(result);
  }

  async function retryEditInspection() {
    if (!workflow) return;
    const result = await runInspection({ source: 'path', filePath: workflow.filePath });
    if (result) applyResult(result, { name: name || workflow.name, workflow });
  }

  const inspection = inspectResult?.inspection ?? null;
  const nodes = inspection?.nodes ?? [];
  const promptCandidate = nodes.find((node) => encodeCandidate(node) === promptValue) ?? null;
  const negativeCandidate = negativeValue ? nodes.find((node) => encodeCandidate(node) === negativeValue) ?? null : null;
  const sameNode = Boolean(promptValue && negativeValue && promptValue === negativeValue);
  const isUi = inspection?.format === 'ui';

  function nodeLabel(node: WorkflowNodeCandidate): string {
    const title = node.title ? ` «${node.title}»` : '';
    const field = /^\d+$/.test(node.inputName) && isUi ? `виджет ${node.inputName}` : `поле ${node.inputName}`;
    const preview = node.preview ? ` — ${node.preview}` : '';
    return `#${node.id} · ${node.classType}${title} · ${field}${preview}`;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || inspecting) return;
    setError(null);
    if (!inspection || !inspectResult) {
      setError(isEdit ? 'Не удалось проверить workflow.' : 'Сначала выберите или проверьте файл workflow.');
      return;
    }
    if (!name.trim()) {
      setError('Укажите название workflow.');
      return;
    }
    if (!promptCandidate) {
      setError('Выберите узел и поле, куда подставлять промпт.');
      return;
    }
    if (negativeValue && !negativeCandidate) {
      setError('Выбранный узел негативного промпта не найден в workflow.');
      return;
    }
    if (sameNode) {
      setError('Промпт и негативный промпт не могут записываться в одно и то же поле.');
      return;
    }

    setSaving(true);
    try {
      if (isEdit && workflow) {
        const { workflow: updated } = await api.updateWorkflow(workflow.id, {
          name: name.trim(),
          promptNodeId: promptCandidate.id,
          promptInput: promptCandidate.inputName,
          negativeNodeId: negativeCandidate?.id ?? null,
          negativeInput: negativeCandidate?.inputName ?? null,
        });
        onSaved(updated, false);
      } else {
        const { workflow: created } = await api.createWorkflow({
          name: name.trim(),
          source,
          ...(source === 'upload'
            ? { content: fileContent, fileName: fileName || 'workflow.json' }
            : { filePath: filePath.trim() }),
          promptNodeId: promptCandidate.id,
          promptInput: promptCandidate.inputName,
          negativeNodeId: negativeCandidate?.id ?? null,
          negativeInput: negativeCandidate?.inputName ?? null,
          isDefault: makeDefault,
        });
        onSaved(created, true);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const canSubmit = Boolean(inspection && promptCandidate && !sameNode && name.trim() && !saving && !inspecting);

  return (
    <Modal
      title={isEdit ? 'Привязка промптов' : 'Добавить workflow'}
      subtitle={
        isEdit
          ? 'Выберите, в какие поля графа подставлять промпт и негативный промпт.'
          : 'Загрузите JSON из ComfyUI или укажите путь к файлу на диске — панель сама найдёт узлы промпта.'
      }
      icon={<Layers size={20} />}
      onClose={saving ? () => undefined : onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>
            Отмена
          </button>
          <button type="submit" form="workflow-form" className="btn btn--primary" disabled={!canSubmit}>
            {saving ? <Spinner size={16} /> : isEdit ? <Save size={16} /> : <Layers size={16} />}
            {saving ? 'Сохраняем…' : isEdit ? 'Сохранить изменения' : 'Добавить в библиотеку'}
          </button>
        </>
      }
    >
      <form id="workflow-form" className="form-stack workflow-form" onSubmit={handleSubmit}>
        {!isEdit ? (
          <>
            <div className="source-tabs" role="tablist" aria-label="Способ добавления workflow">
              <button
                type="button"
                role="tab"
                aria-selected={source === 'upload'}
                className={cx('source-tab', source === 'upload' && 'is-active')}
                onClick={() => switchSource('upload')}
                disabled={inspecting || saving}
              >
                <Upload size={16} /> Загрузить JSON
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={source === 'path'}
                className={cx('source-tab', source === 'path' && 'is-active')}
                onClick={() => switchSource('path')}
                disabled={inspecting || saving}
              >
                <FolderOpen size={16} /> Путь на диске
              </button>
            </div>

            {source === 'upload' ? (
              <div className="field">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="visually-hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleFile(file);
                    event.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className={cx(
                    'upload-zone',
                    dragOver && 'is-dragover',
                    fileName && inspectResult && 'has-file',
                    inspecting && 'is-loading',
                  )}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                  disabled={inspecting || saving}
                >
                  {inspecting ? (
                    <>
                      <Spinner size={26} />
                      <strong>Разбираем workflow…</strong>
                      <span>Ищем текстовые узлы и проверяем формат</span>
                    </>
                  ) : fileName && inspectResult ? (
                    <>
                      <span className="upload-zone__ok">
                        <CheckCircle2 size={24} />
                      </span>
                      <strong>{fileName}</strong>
                      <span>Файл разобран. Нажмите, чтобы выбрать другой.</span>
                    </>
                  ) : (
                    <>
                      <span className="upload-zone__icon">
                        <Upload size={24} />
                      </span>
                      <strong>Перетащите JSON сюда или выберите файл</strong>
                      <span>Экспорт из ComfyUI: File → Export (API) или обычный экспорт · до 5 МБ</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="field">
                <label className="field__label" htmlFor="workflow-path">
                  Путь к JSON-файлу workflow
                </label>
                <div className="model-input-row">
                  <input
                    id="workflow-path"
                    className="input"
                    type="text"
                    value={filePath}
                    onChange={(event) => setFilePath(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void checkPath();
                      }
                    }}
                    placeholder="F:\ComfyUI\workflows\my-workflow.json"
                    spellCheck={false}
                    autoComplete="off"
                    disabled={inspecting || saving}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => void checkPath()}
                    disabled={!filePath.trim() || inspecting || saving}
                  >
                    {inspecting ? <Spinner size={16} /> : <FileJson size={16} />}
                    {inspecting ? 'Проверяем…' : 'Проверить'}
                  </button>
                </div>
                <span className="field__hint">
                  Панель прочитает файл по этому пути при запуске генерации. Если файл переедет — обновите
                  привязку или загрузите копию в панель.
                </span>
              </div>
            )}
          </>
        ) : null}

        {isEdit && inspecting ? (
          <div className="inspect-loading">
            <Spinner size={20} /> Читаем workflow и проверяем привязку…
          </div>
        ) : null}

        {inspectError ? (
          <Callout tone="error" icon={<AlertTriangle size={17} />}>
            <div className="callout-stack">
              <span>{inspectError}</span>
              {isEdit && workflow ? (
                <div className="callout-actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => void retryEditInspection()}
                    disabled={inspecting}
                  >
                    Проверить ещё раз
                  </button>
                </div>
              ) : null}
            </div>
          </Callout>
        ) : null}

        {inspection && inspectResult ? (
          <>
            <div className="inspect-summary">
              <div className="inspect-summary__item">
                <span>Формат</span>
                <Badge tone="violet">{inspection.format === 'api' ? 'API' : 'UI'}</Badge>
              </div>
              <div className="inspect-summary__item">
                <span>Узлов в графе</span>
                <strong>{inspection.nodeCount}</strong>
              </div>
              <div className="inspect-summary__item">
                <span>Текстовых полей</span>
                <strong>{inspection.nodes.length}</strong>
              </div>
              <div className="inspect-summary__item inspect-summary__item--file">
                <span>{isEdit ? 'Файл' : source === 'upload' ? 'Файл загрузки' : 'Путь'}</span>
                <strong title={isEdit ? workflow?.filePath : source === 'upload' ? fileName : filePath}>
                  {isEdit ? workflow?.fileName : source === 'upload' ? fileName : filePath.trim().split(/[\\/]/).pop()}
                </strong>
              </div>
            </div>

            {inspection.nodes.length === 0 ? (
              <Callout tone="warning" icon={<Info size={17} />}>
                В workflow не нашлось текстовых полей. Проверьте, что в графе есть узел вроде CLIPTextEncode
                с заполненным текстом промпта, и экспортируйте файл заново.
              </Callout>
            ) : null}

            <div className="field">
              <label className="field__label" htmlFor="workflow-name">
                Название в библиотеке
              </label>
              <input
                id="workflow-name"
                className="input"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Например, SDXL 16:9 — постеры"
                maxLength={80}
                disabled={saving}
              />
            </div>

            <div className="binding-grid">
              <div className="field">
                <label className="field__label" htmlFor="workflow-prompt-node">
                  Узел основного промпта <span className="field__required">*</span>
                </label>
                <select
                  id="workflow-prompt-node"
                  className="select"
                  value={promptValue}
                  onChange={(event) => {
                    const next = event.target.value;
                    setPromptValue(next);
                    if (next && negativeValue === next) setNegativeValue('');
                  }}
                  disabled={saving || nodes.length === 0}
                >
                  {!promptValue ? <option value="">Выберите узел и поле…</option> : null}
                  {nodes.map((node) => {
                    const value = encodeCandidate(node);
                    return (
                      <option key={value} value={value}>
                        {nodeLabel(node)}
                      </option>
                    );
                  })}
                </select>
                <span className="field__hint">
                  {isUi
                    ? 'UI-формат: текст записывается в виджет узла по его индексу.'
                    : 'API-формат: текст записывается в строковый вход узла (обычно text).'}
                </span>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="workflow-negative-node">
                  Узел негативного промпта
                </label>
                <select
                  id="workflow-negative-node"
                  className="select"
                  value={negativeValue}
                  onChange={(event) => setNegativeValue(event.target.value)}
                  disabled={saving || nodes.length === 0}
                >
                  <option value="">— не использовать —</option>
                  {nodes.map((node) => {
                    const value = encodeCandidate(node);
                    return (
                      <option key={value} value={value} disabled={value === promptValue}>
                        {nodeLabel(node)}
                      </option>
                    );
                  })}
                </select>
                <span className="field__hint">
                  Необязательно. Если выбрать узел, негативный промпт из редактора попадёт в него; иначе поле
                  останется как в файле.
                </span>
              </div>
            </div>

            {sameNode ? (
              <Callout tone="error" icon={<AlertTriangle size={17} />}>
                Промпт и негативный промпт не могут записываться в одно и то же поле.
              </Callout>
            ) : null}

            {!isEdit ? (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={makeDefault}
                  onChange={(event) => setMakeDefault(event.target.checked)}
                  disabled={saving}
                />
                <span>
                  <strong>Сделать workflow основным</strong>
                  <span>Он будет подставляться в новые посты по умолчанию.</span>
                </span>
              </label>
            ) : null}
          </>
        ) : null}

        {error ? (
          <Callout tone="error" icon={<AlertTriangle size={17} />}>
            {error}
          </Callout>
        ) : null}
      </form>
    </Modal>
  );
}
