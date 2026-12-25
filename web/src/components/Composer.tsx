import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  Layers,
  Lightbulb,
  Pin,
  RefreshCw,
  ScrollText,
  Settings2,
  Sparkles,
  WandSparkles,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import { LENGTHS, lengthChars } from '../constants';
import type { Community, ModelInfo, PublicSettings, Workflow } from '../types';
import { cx } from '../utils';
import { CommunityPromptModal } from './CommunityPromptModal';
import { Callout, Spinner, Toggle } from './ui';

export type GeneratePostPayload = { postText: string; imagePrompt: string } | {
  topic: string;
  length: string;
  useSystemPrompt: boolean;
  model?: string;
}

interface ComposerProps {
  community: Community;
  settings: PublicSettings;
  workflows: Workflow[];
  onGenerate: (payload: GeneratePostPayload) => Promise<void>;
  onOpenSettings: () => void;
  onStartDemo: () => Promise<void>;
  onOpenWorkflows: () => void;
  onPinWorkflow: (workflowId: string | null) => Promise<void>;
  onSavePrompt: (prompt: string | null) => Promise<void>;
}

export function Composer({
  community,
  settings,
  workflows,
  onGenerate,
  onOpenSettings,
  onStartDemo,
  onOpenWorkflows,
  onPinWorkflow,
  onSavePrompt,
}: ComposerProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const [topic, setTopic] = useState('');
  const [manual, setManual] = useState(false);
  const [postText, setPostText] = useState('');
  const [imagePrompt, setImagePrompt] = useState('');
  const [length, setLength] = useState<string>('medium');
  const [useSystemPrompt, setUseSystemPrompt] = useState(true);
  const [model, setModel] = useState(settings.textModel);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoStarting, setDemoStarting] = useState(false);
  const [pinSaving, setPinSaving] = useState(false);

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelsWarning, setModelsWarning] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    setModel(settings.textModel);
    setModels([]);
    setModelsLoaded(false);
    setModelsWarning(null);
  }, [settings.textModel, settings.openaiBaseUrl, settings.openaiKeyHint]);

  const pinnedWorkflow = useMemo(
    () => workflows.find((item) => item.id === community.defaultWorkflowId) ?? null,
    [community.defaultWorkflowId, workflows],
  );

  const workflow = useMemo(() => {
    return (
      pinnedWorkflow ??
      workflows.find((item) => item.isDefault) ??
      workflows[0] ??
      null
    );
  }, [pinnedWorkflow, workflows]);

  const workflowSourceLabel = pinnedWorkflow
    ? 'Закреплён за пабликом'
    : workflow?.isDefault
      ? 'Основной workflow из настроек'
      : 'Первый в библиотеке';

  async function loadModels() {
    if (modelsLoading) return;
    setModelsLoading(true);
    setModelsWarning(null);
    try {
      const result = await api.getModels('');
      setModels(result.models);
      setModelsLoaded(true);
      if (result.warning) setModelsWarning(result.warning);
    } catch (err) {
      setModelsWarning(errorMessage(err));
    } finally {
      setModelsLoading(false);
    }
  }

  async function handleDemoStart() {
    setDemoStarting(true);
    try {
      await onStartDemo();
    } finally {
      setDemoStarting(false);
    }
  }

  async function handlePinChange(value: string) {
    if (pinSaving) return;
    setPinSaving(true);
    try {
      await onPinWorkflow(value === '' ? null : value);
    } finally {
      setPinSaving(false);
    }
  }

  const needsKey = !manual && !settings.demoMode && !settings.openaiKeySet;
  const limitError = postText.length > 20000 ? 'Сократите текст поста до 20 000 знаков.'
    : imagePrompt.length > 5000 ? 'Сократите промпт до 5 000 знаков.' : '';
  const canSubmit = !generating && (manual
    ? !limitError && Boolean(postText.trim() || imagePrompt.trim())
    : topic.trim().length >= 3 && !needsKey);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (generating) return;
    setError(null);
    if (manual && !canSubmit) return;
    if (!manual && topic.trim().length < 3) {
      setError('Опишите тему поста хотя бы в двух словах — модели нужен контекст.');
      textareaRef.current?.focus();
      return;
    }
    if (needsKey) {
      setError('API не подключён. Укажите API-ключ в настройках или включите демо-режим.');
      return;
    }
    setGenerating(true);
    try {
      await onGenerate(manual ? { postText, imagePrompt } : {
        topic: topic.trim(),
        length,
        useSystemPrompt,
        model: settings.demoMode ? undefined : model.trim() || undefined,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setGenerating(false);
    }
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (canSubmit) formRef.current?.requestSubmit();
    }
  }

  return (
    <div className="composer">
      <div className="page-heading">
        <div className="eyebrow eyebrow--sm">
          <Sparkles size={13} />
          Новый пост
        </div>
        <h1 className="page-title">Что будем публиковать?</h1>
        <p className="page-lead">
          {manual
            ? `Вставьте текст для сообщества «${community.name}» и промпт для иллюстрации. Достаточно заполнить одно поле, второе можно дополнить в редакторе.`
            : `Опишите идею своими словами — модель напишет текст для сообщества «${community.name}» и подготовит промпт для иллюстрации.`}
        </p>
      </div>

      <div className="composer-grid">
        <form ref={formRef} className="panel composer-card" onSubmit={handleSubmit} noValidate>
          <div className="segmented composer-mode" role="group" aria-label="Способ создания поста">
            {[false, true].map(value => (
              <button key={String(value)} type="button" className={cx('segmented__item', manual === value && 'is-active')}
                aria-pressed={manual === value} disabled={generating} onClick={() => { setManual(value); setError(null); }}>
                {value ? 'Ввести вручную' : 'Сгенерировать'}
              </button>
            ))}
          </div>
          {manual ? (
            <>
              <label className="field">
                <span className="field__label field__label--lg">Текст поста</span>
                <textarea className="textarea composer-textarea" rows={8} value={postText} disabled={generating}
                  placeholder="Напишите или вставьте готовый текст" onKeyDown={handleTextareaKeyDown}
                  onChange={event => setPostText(event.target.value)} />
                <span className="field__hint">{postText.length} / 20 000</span>
              </label>
              <label className="field">
                <span className="field__label field__label--lg">Промпт для иллюстрации</span>
                <textarea className="textarea" rows={5} value={imagePrompt} disabled={generating}
                  placeholder="Опишите изображение для ComfyUI" onKeyDown={handleTextareaKeyDown}
                  onChange={event => setImagePrompt(event.target.value)} />
                <span className="field__hint">{imagePrompt.length} / 5 000</span>
              </label>
            </>
          ) : <>
          {settings.demoMode ? (
            <Callout tone="info" icon={<Sparkles size={17} />} className="composer-demo-note">
              <div className="callout-row">
                <span>Демо-режим: текст, изображение и публикация будут имитированы.</span>
                <button type="button" className="link-btn" onClick={onOpenSettings}>
                  Настройки
                </button>
              </div>
            </Callout>
          ) : null}

          {needsKey ? (
            <Callout tone="warning" icon={<AlertTriangle size={17} />}>
              <div className="callout-stack">
                <strong>API пока не подключён</strong>
                <span>
                  Укажите адрес API, ключ и модель в настройках, чтобы генерировать настоящие посты, или включите демо-режим и
                  попробуйте панель без настройки.
                </span>
                <div className="callout-actions">
                  <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenSettings}>
                    <Settings2 size={14} /> Указать ключ
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary-soft btn--sm"
                    onClick={() => void handleDemoStart()}
                    disabled={demoStarting}
                  >
                    {demoStarting ? <Spinner size={14} /> : <Sparkles size={14} />}
                    Включить демо-режим
                  </button>
                </div>
              </div>
            </Callout>
          ) : null}

          {/* Бриф */}
          <div className="field">
            <div className="field__label-row">
              <label className="field__label field__label--lg" htmlFor="composer-topic">
                Бриф
              </label>
              <span className="field__optional">тема, факты, посыл — своими словами</span>
            </div>
            <div className="textarea-wrap">
              <textarea
                id="composer-topic"
                ref={textareaRef}
                className="textarea composer-textarea"
                value={topic}
                onChange={(event) => {
                  setTopic(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={handleTextareaKeyDown}
                placeholder="Например: анонс бесплатного вебинара о том, как планировать контент в небольшом сообществе. Расскажи, кому будет полезно, что разберём и как присоединиться."
                rows={6}
                maxLength={2000}
                disabled={generating}
                autoFocus
              />
              <span className="char-counter">{topic.length} / 2000</span>
            </div>
          </div>

          {/* Системный промпт */}
          <div className={cx('prompt-card', !useSystemPrompt && 'prompt-card--bypass')}>
            <div className="prompt-card__head">
              <span className="prompt-card__icon">
                <ScrollText size={17} />
              </span>
              <div className="prompt-card__titles">
                <span className="prompt-card__title">Системный промпт</span>
                <span className="prompt-card__subtitle">
                  {useSystemPrompt
                    ? `Для паблика «${community.name}»`
                    : 'Пост создаётся в обход системного промпта'}
                </span>
              </div>
              <label className="prompt-card__switch">
                <span>{useSystemPrompt ? 'Использовать' : 'Обойти'}</span>
                <Toggle
                  checked={useSystemPrompt}
                  onChange={setUseSystemPrompt}
                  disabled={generating}
                  label="Использовать системный промпт"
                />
              </label>
            </div>
            <div className="prompt-card__preview">
              {useSystemPrompt
                ? community.systemPrompt ?? settings.defaultSystemPrompt
                : 'Системный промпт отключён только для этого поста: модель опирается исключительно на бриф. Настройка не меняется — следующие посты снова будут созданы с системным промптом.'}
            </div>
            <div className="prompt-card__foot">
              <span>{community.systemPrompt ? 'Свой промпт паблика' : 'Встроенный промпт'}</span>
              <button type="button" className="link-btn" onClick={() => setPromptOpen(true)} disabled={generating || pinSaving}>
                <Settings2 size={13} /> Изменить
              </button>
            </div>
          </div>

          {/* Объём */}
          <div className="field">
            <span className="field__label field__label--lg">Объём</span>
            <div className="length-wrap length-wrap--wide" role="radiogroup" aria-label="Объём поста">
              {LENGTHS.map((item) => {
                const active = length === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={cx('length-card', active && 'is-active')}
                    onClick={() => setLength(item.id)}
                    disabled={generating}
                  >
                    <span className="length-card__label">{item.label}</span>
                    <span className="length-card__hint">{item.chars}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Модель */}
          <div className="field">
            <div className="field__label-row">
              <label className="field__label" htmlFor="composer-model">
                Модель для текста
              </label>
              <button
                type="button"
                className="link-btn link-btn--muted"
                onClick={() => void loadModels()}
                disabled={modelsLoading}
              >
                <RefreshCw size={12} className={modelsLoading ? 'spin' : undefined} />
                {modelsLoading ? 'Загружаем каталог…' : 'Обновить каталог'}
              </button>
            </div>
            <input
              id="composer-model"
              className="input"
              type="text"
              list="composer-models"
              value={model}
              onFocus={() => {
                if (!modelsLoaded) void loadModels();
              }}
              onChange={(event) => setModel(event.target.value)}
              placeholder={settings.textModel}
              spellCheck={false}
              autoComplete="off"
              disabled={generating || settings.demoMode}
            />
            <datalist id="composer-models">
              {models.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </datalist>
            <span className="field__hint">
              {settings.demoMode
                ? 'В демо-режиме модель не используется — текст собирается по шаблону.'
                : modelsWarning
                  ? `Каталог недоступен: ${modelsWarning} Можно ввести идентификатор вручную.`
                  : modelsLoaded
                    ? `В каталоге ${models.length} моделей. Можно ввести любой идентификатор вручную.`
                    : 'Начните вводить название или откройте список — каталог загрузится автоматически.'}
            </span>
          </div>

          </>}
          {manual && limitError ? <Callout tone="error">{limitError}</Callout> : error ? (
            <Callout tone="error" icon={<AlertTriangle size={17} />}>
              {error}
            </Callout>
          ) : null}

          <div className="composer-footer">
            <div className="composer-summary">
              {manual ? <span className="composer-summary__value">Без генерации текста и промпта</span> : <>
              <span className="composer-summary__label">Получится</span>
              <span className="composer-summary__value">
                {lengthChars(length)} · {useSystemPrompt ? 'с системным промптом' : 'в обход системного промпта'}
              </span>
              </>}
            </div>
            <button type="submit" className="btn btn--primary btn--lg composer-submit" disabled={!canSubmit}>
              {generating ? <Spinner size={19} /> : manual ? <ArrowRight size={19} /> : <WandSparkles size={19} />}
              {manual ? (generating ? 'Сохраняем…' : 'Создать черновик') : generating ? 'Пишем пост…' : 'Сгенерировать пост'}
            </button>
          </div>
          <p className="composer-shortcut">
            {manual ? 'Ctrl + Enter — создать черновик и открыть редактор.' : needsKey
              ? 'Генерация станет доступна после подключения API или включения демо-режима.'
              : 'Ctrl + Enter — быстрый запуск. Текст и промпт можно будет отредактировать перед генерацией картинки.'}
          </p>
        </form>

        <aside className="composer-side">
          {!manual && <section className="panel side-card">
            <h3 className="side-card__title">Как это работает</h3>
            <ol className="flow-list">
              <li>
                <span className="flow-list__num">1</span>
                <div>
                  <strong>Вы описываете идею</strong>
                  <span>Объём и системный промпт помогают попасть в стиль паблика.</span>
                </div>
              </li>
              <li>
                <span className="flow-list__num">2</span>
                <div>
                  <strong>Модель пишет текст и промпт</strong>
                  <span>Пост — на русском, промпт для картинки — на английском.</span>
                </div>
              </li>
              <li>
                <span className="flow-list__num">3</span>
                <div>
                  <strong>ComfyUI рисует иллюстрацию</strong>
                  <span>Промпт подставляется в workflow и уходит в ComfyUI по HTTP API.</span>
                </div>
              </li>
              <li>
                <span className="flow-list__num">4</span>
                <div>
                  <strong>Вы публикуете пост в VK</strong>
                  <span>После проверки текста, картинки и метаданных в превью.</span>
                </div>
              </li>
            </ol>
          </section>}

          <section className="panel side-card">
            <div className="side-card__head">
              <span className="side-card__icon">
                <Layers size={17} />
              </span>
              <h3 className="side-card__title">Workflow для иллюстрации</h3>
            </div>
            {workflow ? (
              <>
                <div className="workflow-brief">
                  <div className="workflow-brief__name">{workflow.name}</div>
                  <div className="workflow-brief__meta">
                    {workflow.format.toUpperCase()} · {workflow.nodeCount} узлов · промпт в узле {workflow.promptNodeId}
                  </div>
                  <div className={cx('workflow-brief__source', pinnedWorkflow && 'is-pinned')}>
                    {pinnedWorkflow ? <Pin size={12} /> : <Bookmark size={12} />}
                    {workflowSourceLabel}
                  </div>
                </div>
                {workflow.format === 'ui' ? (
                  <p className="side-card__warning">
                    Workflow в UI-формате не подходит для HTTP API. Экспортируйте граф через File → Export (API) в
                    ComfyUI и загрузите заново.
                  </p>
                ) : null}
                <div className="field workflow-pin">
                  <label className="field__label" htmlFor="composer-pin-workflow">
                    <Pin size={13} /> Закрепить за пабликом
                  </label>
                  <select
                    id="composer-pin-workflow"
                    className="input select-input"
                    value={pinnedWorkflow?.id ?? ''}
                    onChange={(event) => void handlePinChange(event.target.value)}
                    disabled={pinSaving || generating || workflows.length === 0}
                  >
                    <option value="">Общий workflow по умолчанию</option>
                    {workflows.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.format === 'ui' ? ' · UI-формат' : ''}
                        {item.isDefault ? ' · основной' : ''}
                      </option>
                    ))}
                  </select>
                  <span className="field__hint">
                    {pinnedWorkflow
                      ? `«${community.name}» будет использовать «${pinnedWorkflow.name}» при генерации.`
                      : 'Если не закреплять, паблик берёт основной workflow из настроек.'}
                  </span>
                </div>
                <button type="button" className="btn btn--secondary btn--sm btn--block" onClick={onOpenWorkflows}>
                  Библиотека workflow <ArrowRight size={14} />
                </button>
              </>
            ) : (
              <>
                <p className="side-card__text">
                  В библиотеке пока нет workflow. Без него не получится сгенерировать изображение.
                </p>
                <button type="button" className="btn btn--secondary btn--sm btn--block" onClick={onOpenWorkflows}>
                  Добавить workflow <ArrowRight size={14} />
                </button>
              </>
            )}
          </section>

          {!manual && <section className="panel side-card side-card--tip">
            <div className="side-card__head">
              <span className="side-card__icon side-card__icon--warm">
                <Lightbulb size={17} />
              </span>
              <h3 className="side-card__title">Совет по брифу</h3>
            </div>
            <p className="side-card__text">
              Чем конкретнее бриф, тем меньше модель додумывает. Укажите повод, ключевую мысль, что читатель
              должен сделать после прочтения, и добавьте пару деталей, которые нельзя придумывать.
            </p>
          </section>}
        </aside>
      </div>
      {promptOpen && (
        <CommunityPromptModal
          community={community}
          defaultPrompt={settings.defaultSystemPrompt}
          onSave={onSavePrompt}
          onClose={() => setPromptOpen(false)}
        />
      )}
    </div>
  );
}
