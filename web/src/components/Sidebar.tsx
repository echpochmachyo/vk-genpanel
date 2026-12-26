import { KeyRound, Layers, Plus, Settings, Sparkles, Trash2 } from 'lucide-react';
import type { Community } from '../types';
import { cx, formatCount } from '../utils';
import { Avatar } from './ui';

interface SidebarProps {
  communities: Community[];
  selectedId: string | null;
  view: 'workspace' | 'workflows';
  workflowCount: number;
  demoMode: boolean;
  onSelectCommunity: (id: string) => void;
  onAddCommunity: () => void;
  onChangeToken: (community: Community) => void;
  onDeleteCommunity: (community: Community) => void;
  onOpenWorkflows: () => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  communities,
  selectedId,
  view,
  workflowCount,
  demoMode,
  onSelectCommunity,
  onAddCommunity,
  onChangeToken,
  onDeleteCommunity,
  onOpenWorkflows,
  onOpenSettings,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <div className="brand-mark" aria-hidden="true">
          <Sparkles size={21} strokeWidth={2.4} />
        </div>
        <div className="brand-text">
          <span className="brand-text__name">GenPanel</span>
          <span className="brand-text__sub">контент-студия VK</span>
        </div>
      </div>

      <div className="sidebar__scroll">
        <div className="sidebar__section-head">
          <span className="sidebar__section-title">Паблики</span>
          <span className="sidebar__section-count">{communities.length}</span>
          <button
            type="button"
            className="icon-btn icon-btn--accent sidebar__add"
            onClick={onAddCommunity}
            title="Добавить паблик"
            aria-label="Добавить паблик"
          >
            <Plus size={16} />
          </button>
        </div>

        {communities.length === 0 ? (
          <div className="sidebar__empty">
            <p>Пока нет ни одного паблика.</p>
            <button type="button" className="sidebar__empty-link" onClick={onAddCommunity}>
              Добавить первый
            </button>
          </div>
        ) : (
          <nav className="community-list" aria-label="Сообщества">
            {communities.map((community) => {
              const active = view === 'workspace' && community.id === selectedId;
              return (
                <div key={community.id} className={cx('community-item', active && 'is-active')}>
                  <button
                    type="button"
                    className="community-item__main"
                    onClick={() => onSelectCommunity(community.id)}
                    title={community.name}
                  >
                    <Avatar community={community} size="md" />
                    <span className="community-item__text">
                      <span className="community-item__name">
                        <span className="community-item__name-text">{community.name}</span>
                        {community.isDemo ? <span className="mini-tag mini-tag--violet">демо</span> : null}
                      </span>
                      <span className="community-item__meta">
                        {community.screenName ? `@${community.screenName}` : community.vkGroupId > 0 ? `ID ${community.vkGroupId}` : 'Без ключа VK'}
                      </span>
                    </span>
                  </button>
                  {!community.isDemo && (
                    <button
                      type="button"
                      className="community-item__key"
                      title={community.tokenHint ? 'Обновить подключение VK ID' : 'Подключить VK ID'}
                      aria-label={`Настроить VK ID для паблика ${community.name}`}
                      onClick={() => onChangeToken(community)}
                    >
                      <KeyRound size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="community-item__delete"
                    title="Удалить паблик из панели"
                    aria-label={`Удалить паблик ${community.name} из панели`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDeleteCommunity(community);
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              );
            })}
          </nav>
        )}
      </div>

      <div className="sidebar__bottom">
        {demoMode ? (
          <div className="demo-indicator">
            <span className="demo-indicator__icon">
              <Sparkles size={15} />
            </span>
            <div>
              <strong>Демо-режим включён</strong>
              <span>Генерация и публикация имитируются</span>
            </div>
          </div>
        ) : null}

        <nav className="sidebar-nav" aria-label="Разделы">
          <button
            type="button"
            className={cx('sidebar-nav__item', view === 'workflows' && 'is-active')}
            onClick={onOpenWorkflows}
            title="Библиотека workflow"
            aria-label={`Библиотека workflow, ${formatCount(workflowCount)}`}
          >
            <Layers size={18} />
            <span>Workflow</span>
            <span className="sidebar-nav__badge">{formatCount(workflowCount)}</span>
          </button>
          <button
            type="button"
            className="sidebar-nav__item"
            onClick={onOpenSettings}
            title="Настройки"
            aria-label="Настройки"
          >
            <Settings size={18} />
            <span>Настройки</span>
          </button>
        </nav>
        <div className="sidebar__foot">GenPanel 1.0 · данные остаются у вас</div>
      </div>
    </aside>
  );
}
