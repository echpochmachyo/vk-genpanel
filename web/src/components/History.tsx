import {
  ArrowRight,
  ExternalLink,
  History as HistoryIcon,
  Image as ImageIcon,
  Plus,
  Sparkles,
  Type,
} from 'lucide-react';
import { lengthLabel } from '../constants';
import type { Community, Post } from '../types';
import { cx, formatShortDate, plural, statusMeta } from '../utils';
import { Badge, Spinner } from './ui';

interface HistoryProps {
  posts: Post[];
  community: Community;
  loading: boolean;
  demoMode: boolean;
  onOpenPost: (postId: string) => void;
  onNewPost: () => void;
}

function postTitle(post: Post): string {
  const firstLine = post.postText
    .split(/\n+/)
    .map((line) => line.trim())
    .find(Boolean);
  const raw = firstLine || post.topic || 'Без названия';
  return raw.length > 78 ? `${raw.slice(0, 77).trimEnd()}…` : raw;
}

function postExcerpt(post: Post): string {
  const lines = post.postText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rest = lines.slice(1).join(' ');
  if (rest) return rest;
  return post.topic;
}

export function History({ posts, community, loading, demoMode, onOpenPost, onNewPost }: HistoryProps) {
  const publishedCount = posts.filter((post) => post.status === 'published').length;

  return (
    <div className="history">
      <div className="page-heading page-heading--row">
        <div>
          <div className="eyebrow eyebrow--sm">
            <HistoryIcon size={13} />
            История
          </div>
          <h1 className="page-title">Посты сообщества</h1>
          <p className="page-lead">
            {posts.length > 0
              ? `${posts.length} ${plural(posts.length, 'пост', 'поста', 'постов')}, из них ${publishedCount} ${plural(publishedCount, 'опубликован', 'опубликовано', 'опубликовано')}. Черновики и готовые публикации хранятся в базе панели.`
              : `Здесь будут собираться посты для сообщества «${community.name}».`}
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={onNewPost}>
          <Plus size={17} /> Новый пост
        </button>
      </div>

      {loading ? (
        <div className="history-grid" aria-label="Загружаем посты">
          {[0, 1, 2].map((index) => (
            <div className="history-card history-card--skeleton" key={index}>
              <div className="skeleton history-card__media-skeleton" />
              <div className="history-card__body">
                <div className="skeleton skeleton--line" style={{ width: '38%' }} />
                <div className="skeleton skeleton--line" style={{ width: '82%', height: 20 }} />
                <div className="skeleton skeleton--line" style={{ width: '100%' }} />
                <div className="skeleton skeleton--line" style={{ width: '64%' }} />
              </div>
            </div>
          ))}
        </div>
      ) : posts.length === 0 ? (
        <div className="panel empty-state">
          <div className="empty-state__art" aria-hidden="true">
            <div className="empty-state__art-glow" />
            <div className="empty-state__sheet empty-state__sheet--back" />
            <div className="empty-state__sheet empty-state__sheet--mid" />
            <div className="empty-state__sheet empty-state__sheet--front">
              <div className="empty-state__sheet-image">
                <Sparkles size={20} />
              </div>
              <span />
              <span />
              <span style={{ width: '55%' }} />
            </div>
          </div>
          <h2>Здесь появятся ваши посты</h2>
          <p>
            Опишите идею в пару предложений — панель сгенерирует текст и иллюстрацию, а вы сможете проверить
            их и опубликовать в сообществе «{community.name}».
            {demoMode ? ' Сейчас включён демо-режим: всё можно попробовать без ключей.' : ''}
          </p>
          <button type="button" className="btn btn--primary btn--lg" onClick={onNewPost}>
            <Sparkles size={18} /> Создать первый пост
          </button>
        </div>
      ) : (
        <div className="history-grid">
          {posts.map((post) => {
            const meta = statusMeta(post.status);
            const isBusy = post.status === 'generating' || post.status === 'publishing';
            return (
              <article className="history-card" key={post.id}>
                <button
                  type="button"
                  className="history-card__media"
                  onClick={() => onOpenPost(post.id)}
                  aria-label={`Открыть пост: ${postTitle(post)}`}
                >
                  {post.images[0] ? (
                    <img src={post.images[0].url} alt="" loading="lazy" />
                  ) : (
                    <span className="history-card__placeholder">
                      {isBusy ? <Spinner size={24} /> : <ImageIcon size={26} />}
                      <span>{isBusy ? 'Идёт генерация…' : 'Без иллюстрации'}</span>
                    </span>
                  )}
                  <span className="history-card__status">
                    <Badge tone={meta.tone} dot>
                      {meta.label}
                    </Badge>
                  </span>
                  {post.images.length > 1 ? (
                    <span className="history-card__count">+{post.images.length - 1} фото</span>
                  ) : null}
                </button>

                <div className="history-card__body">
                  <div className="history-card__meta">
                    <span>{formatShortDate(post.createdAt)}</span>
                    <span className="dot-sep">·</span>
                    {post.length === 'manual' ? <span>Ручной ввод</span> : <>
                      <span>{lengthLabel(post.length)}</span>
                      <span className="dot-sep">·</span>
                      <span>{post.useSystemPrompt ? 'с системным промптом' : 'без системного промпта'}</span>
                    </>}
                  </div>
                  <button type="button" className="history-card__title-btn" onClick={() => onOpenPost(post.id)}>
                    <h3>{postTitle(post)}</h3>
                  </button>
                  <p className="history-card__excerpt">{postExcerpt(post)}</p>
                  <div className={cx('history-card__footer')}>
                    <span className="history-card__facts">
                      <Type size={13} /> {post.postText.length} знаков
                    </span>
                    <div className="history-card__actions">
                      {post.status === 'published' && post.vkPostUrl && !community.isDemo && !demoMode ? (
                        <a
                          className="icon-btn icon-btn--ghost"
                          href={post.vkPostUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Открыть запись во ВКонтакте"
                          aria-label="Открыть запись во ВКонтакте"
                        >
                          <ExternalLink size={16} />
                        </a>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() => onOpenPost(post.id)}
                      >
                        Открыть <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
