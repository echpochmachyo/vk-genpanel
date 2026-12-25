import {
  FileJson,
  FolderOpen,
  Info,
  Layers,
  Pencil,
  Plus,
  Star,
  Trash2,
  Type,
} from 'lucide-react';
import type { Workflow } from '../types';
import { cx, plural } from '../utils';
import { Badge } from './ui';

interface WorkflowsPageProps {
  workflows: Workflow[];
  onAdd: () => void;
  onEdit: (workflow: Workflow) => void;
  onSetDefault: (workflow: Workflow) => void;
  onDelete: (workflow: Workflow) => void;
}

function nodeSummary(nodeId: string, input: string | null, classType?: string): string {
  const field = input && /^\d+$/.test(input) ? `виджет ${input}` : `поле ${input ?? 'text'}`;
  return `узел ${nodeId} · ${field}${classType ? ` · ${classType}` : ''}`;
}

export function WorkflowsPage({ workflows, onAdd, onEdit, onSetDefault, onDelete }: WorkflowsPageProps) {
  const defaultWorkflow = workflows.find((item) => item.isDefault) ?? workflows[0] ?? null;

  return (
    <div className="workflows-page">
      <div className="page-heading page-heading--row">
        <div>
          <div className="eyebrow eyebrow--sm">
            <Layers size={13} />
            Workflow
          </div>
          <h1 className="page-title">Библиотека workflow</h1>
          <p className="page-lead">
            Графы ComfyUI, по которым панель генерирует иллюстрации. Промпт из редактора подставляется в
            выбранный узел, а готовый граф отправляется в ComfyUI через HTTP API (<code>POST /prompt</code>).
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={onAdd}>
          <Plus size={17} /> Добавить workflow
        </button>
      </div>

      <section className="workflow-info">
        <span className="workflow-info__icon">
          <Info size={18} />
        </span>
        <div className="workflow-info__body">
          <strong>Какие файлы подходят</strong>
          <div className="workflow-info__cols">
            <p>
              <b>API-формат</b> — экспорт <code>File → Export (API)</code>, он нужен для генерации через HTTP
              API. Промпт пишется в строковый вход узла, обычно <code>CLIPTextEncode.text</code>.
            </p>
            <p>
              <b>UI-формат</b> — обычный экспорт графа с массивом <code>nodes</code>. Его можно хранить в
              библиотеке, но HTTP API ComfyUI такой файл не принимает: переэкспортируйте граф через{' '}
              <code>File → Export (API)</code>.
            </p>
            <p>
              <b>Вывод картинки</b> — в графе должен быть узел сохранения результата, например{' '}
              <code>SaveImage</code>. При добавлении панель сама предложит узлы промпта и негатива.
            </p>
          </div>
        </div>
      </section>

      {workflows.length === 0 ? (
        <div className="panel empty-state">
          <div className="empty-state__art empty-state__art--workflow" aria-hidden="true">
            <div className="empty-state__art-glow" />
            <div className="empty-state__sheet empty-state__sheet--front">
              <div className="empty-state__sheet-image">
                <Layers size={20} />
              </div>
              <span />
              <span />
              <span style={{ width: '55%' }} />
            </div>
          </div>
          <h2>Добавьте первый workflow</h2>
          <p>
            Загрузите JSON, экспортированный из ComfyUI, или укажите путь к файлу на диске. Панель проверит
            граф и поможет выбрать узлы для промпта и негативного промпта.
          </p>
          <button type="button" className="btn btn--primary btn--lg" onClick={onAdd}>
            <Plus size={18} /> Добавить workflow
          </button>
        </div>
      ) : (
        <>
          {defaultWorkflow ? (
            <p className="workflow-default-note">
              <Star size={14} />
              <span>
                По умолчанию для новых постов используется <strong>«{defaultWorkflow.name}»</strong>. При
                необходимости переключите основной workflow на карточке.
              </span>
            </p>
          ) : null}
          <div className="workflow-grid">
            {workflows.map((workflow) => (
              <article className={cx('panel workflow-card', workflow.isDefault && 'is-default')} key={workflow.id}>
                <div className="workflow-card__top">
                  <span className="workflow-card__icon">
                    <Layers size={19} />
                  </span>
                  <div className="workflow-card__title-wrap">
                    <h3>{workflow.name}</h3>
                    <div className="workflow-card__badges">
                      <Badge tone={workflow.format === 'api' ? 'violet' : 'blue'}>
                        {workflow.format === 'api' ? 'API-формат' : 'UI-формат · не для генерации'}
                      </Badge>
                      <Badge>
                        {workflow.nodeCount} {plural(workflow.nodeCount, 'узел', 'узла', 'узлов')}
                      </Badge>
                      {workflow.isDefault ? (
                        <Badge tone="amber">
                          <Star size={11} /> основной
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="workflow-card__file" title={workflow.filePath}>
                  {workflow.managed ? <FileJson size={14} /> : <FolderOpen size={14} />}
                  <span>{workflow.filePath}</span>
                </div>

                {workflow.format === 'ui' ? (
                  <p className="workflow-card__warning">
                    <Info size={14} />
                    <span>
                      UI-формат не подходит для HTTP API — экспортируйте граф через{' '}
                      <code>File → Export (API)</code> и загрузите заново.
                    </span>
                  </p>
                ) : null}

                <div className="workflow-card__bindings">
                  <div className="workflow-binding">
                    <span className="workflow-binding__icon workflow-binding__icon--violet">
                      <Type size={15} />
                    </span>
                    <div>
                      <span className="workflow-binding__label">Промпт</span>
                      <span className="workflow-binding__value">
                        {nodeSummary(workflow.promptNodeId, workflow.promptInput, workflow.promptClassType)}
                      </span>
                    </div>
                  </div>
                  <div className="workflow-binding">
                    <span className="workflow-binding__icon">
                      <Type size={15} />
                    </span>
                    <div>
                      <span className="workflow-binding__label">Негативный промпт</span>
                      <span className="workflow-binding__value">
                        {workflow.negativeNodeId
                          ? nodeSummary(workflow.negativeNodeId, workflow.negativeInput)
                          : 'не используется'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="workflow-card__footer">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => onEdit(workflow)}
                  >
                    <Pencil size={14} /> Привязка промптов
                  </button>
                  <div className="workflow-card__footer-right">
                    {!workflow.isDefault ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => onSetDefault(workflow)}
                        title="Сделать workflow основным"
                      >
                        <Star size={14} /> Основным
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="icon-btn icon-btn--ghost icon-btn--danger"
                      onClick={() => onDelete(workflow)}
                      title="Удалить workflow"
                      aria-label={`Удалить workflow ${workflow.name}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
