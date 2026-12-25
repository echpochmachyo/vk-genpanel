import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  Eye,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  MessageCircle,
  MoreHorizontal,
  RefreshCw,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  WandSparkles,
  Heart,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import { cleanEditorText } from '../cleanPostText';
import { lengthChars, lengthLabel } from '../constants';
import type { Community, Job, Post, PostExifImage, PostStatus, PublicSettings, Workflow } from '../types';
import { cx, exifGroupLabel, formatBytes, formatDateTime, statusMeta } from '../utils';
import type { ConfirmOptions } from './ConfirmDialog';
import { ManualPublishModal } from './ManualPublishModal';
import type { ToastType } from './Toasts';
import { Avatar, Badge, Callout, Spinner } from './ui';

interface FormState {
  postText: string;
  imagePrompt: string;
  negativePrompt: string;
  workflowId: string | null;
}

interface PersistResult {
  ok: boolean;
  post?: Post;
  error?: string;
}

function formsEqual(a: FormState, b: FormState): boolean {
  return (
    a.postText === b.postText &&
    a.imagePrompt === b.imagePrompt &&
    a.negativePrompt === b.negativePrompt &&
    a.workflowId === b.workflowId
  );
}

interface EditorProps {
  post: Post;
  community: Community;
  settings: PublicSettings;
  workflows: Workflow[];
  onPostUpdate: (post: Post, silent?: boolean) => void;
  onPostDeleted: (postId: string) => void;
  onBackToComposer: () => void;
  onOpenHistory: () => void;
  onOpenWorkflows: () => void;
  notify: (type: ToastType, message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export function Editor({
  post,
  community,
  settings,
  workflows,
  onPostUpdate,
  onPostDeleted,
  onBackToComposer,
  onOpenHistory,
  onOpenWorkflows,
  notify,
  confirm,
}: EditorProps) {
  const pickWorkflowId = (): string | null => {
    if (post.workflowId && workflows.some((item) => item.id === post.workflowId)) return post.workflowId;
    return (
      workflows.find((item) => item.id === community.defaultWorkflowId)?.id ??
      workflows.find((item) => item.isDefault)?.id ??
      workflows[0]?.id ??
      null
    );
  };

  const [form, setForm] = useState<FormState>(() => ({
    postText: post.postText,
    imagePrompt: post.imagePrompt,
    negativePrompt: post.negativePrompt,
    workflowId: pickWorkflowId(),
  }));

  const formRef = useRef(form);
  formRef.current = form;
  const postRef = useRef(post);
  postRef.current = post;
  const savedRef = useRef<FormState>(form);
  const saveSeqRef = useRef(0);
  const lastSavedSeqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const [saveState, setSaveState] = useState<'saved' | 'unsaved' | 'saving' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [job, setJob] = useState<Job | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [startingImage, setStartingImage] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(
    post.publishError?.startsWith('Ключ доступа не подходит для этого сообщества.')
      ? 'При прошлой публикации VK отклонил авторизацию сообщества (код 27). Для публикации с фото нужен пользовательский токен с правами wall и photos.'
      : post.publishError,
  );
  const [deleting, setDeleting] = useState(false);
  const [showNegative, setShowNegative] = useState(Boolean(post.negativePrompt));
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [beforeCleanup, setBeforeCleanup] = useState<string | null>(null);

  // Метаданные изображений (EXIF/GPS/XMP/IPTC/текстовые чанки).
  const [exifImages, setExifImages] = useState<PostExifImage[] | null>(null);
  const [exifLoading, setExifLoading] = useState(false);
  const [exifError, setExifError] = useState<string | null>(null);
  const [exifClearing, setExifClearing] = useState(false);
  const [exifOpen, setExifOpen] = useState(false);
  const exifSeqRef = useRef(0);
  const imagesKey = post.images.map((image) => image.url).join('|');

  // Промпт изображения растёт по содержимому (до 360px), чтобы текст не обрезался по нижнему краю.
  const imagePromptRef = useRef<HTMLTextAreaElement | null>(null);
  const resizeImagePrompt = useCallback(() => {
    const el = imagePromptRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(360, Math.max(128, el.scrollHeight + border))}px`;
  }, []);

  useLayoutEffect(() => {
    resizeImagePrompt();
  }, [form.imagePrompt, resizeImagePrompt]);

  useEffect(() => {
    const el = imagePromptRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => resizeImagePrompt());
    observer.observe(el);
    return () => observer.disconnect();
  }, [resizeImagePrompt]);

  const isPublished = post.status === 'published';
  const isServerPublishing = post.status === 'publishing';
  const isPublishing = publishing || isServerPublishing;
  const isGenerating = post.status === 'generating';
  const locked = isPublished || isServerPublishing || publishing;
  const simulated = settings.demoMode || community.isDemo;
  const showAutomatic = community.isDemo || Boolean(community.tokenHint);

  /* ------------------------- автосохранение ------------------------- */

  const persist = useCallback(
    async (snapshot: FormState): Promise<PersistResult> => {
      const currentPost = postRef.current;
      const seq = ++saveSeqRef.current;
      setSaveState('saving');
      setSaveError(null);
      try {
        const { post: updated } = await api.updatePost(currentPost.id, {
          postText: snapshot.postText,
          imagePrompt: snapshot.imagePrompt,
          negativePrompt: snapshot.negativePrompt,
          workflowId: snapshot.workflowId,
        });
        if (postRef.current.id !== currentPost.id) return { ok: true, post: updated };
        if (seq >= lastSavedSeqRef.current) {
          lastSavedSeqRef.current = seq;
          savedRef.current = snapshot;
          setSaveState(formsEqual(formRef.current, snapshot) ? 'saved' : 'unsaved');
          onPostUpdate(updated, true);
        }
        return { ok: true, post: updated };
      } catch (err) {
        const message = errorMessage(err);
        if (postRef.current.id === currentPost.id) {
          setSaveState('error');
          setSaveError(message);
        }
        return { ok: false, error: message };
      }
    },
    [onPostUpdate],
  );

  useEffect(() => {
    if (locked) return;
    if (formsEqual(form, savedRef.current)) {
      setSaveState((state) => state === 'unsaved' ? 'saved' : state);
      return;
    }
    setSaveState('unsaved');
    const snapshot = form;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void persist(snapshot);
    }, 750);
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [form, locked, persist]);

  // Досохраняем изменения при уходе с экрана редактора.
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      const current = postRef.current;
      const snapshot = formRef.current;
      if (current.status === 'published' || current.status === 'publishing') return;
      if (formsEqual(snapshot, savedRef.current)) return;
      void api
        .updatePost(current.id, {
          postText: snapshot.postText,
          imagePrompt: snapshot.imagePrompt,
          negativePrompt: snapshot.negativePrompt,
          workflowId: snapshot.workflowId,
        })
        .then(({ post: updated }) => onPostUpdate(updated, true))
        .catch(() => undefined);
    };
  }, [onPostUpdate]);

  const flushSave = useCallback(async (): Promise<void> => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const snapshot = formRef.current;
    if (formsEqual(snapshot, savedRef.current)) return;
    const result = await persist(snapshot);
    if (!result.ok) {
      throw new Error(result.error || 'Не удалось сохранить изменения. Проверьте соединение с сервером.');
    }
  }, [persist]);

  const retrySave = useCallback(() => {
    void persist(formRef.current);
  }, [persist]);

  /* ------------------------- опрос генерации ------------------------ */

  useEffect(() => {
    if (post.status !== 'generating') return;
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;

    const tick = async () => {
      try {
        const result = await api.getPostJob(post.id);
        if (cancelled) return;
        failures = 0;
        if (result.job) {
          setJob(result.job);
          if (result.job.status === 'failed') {
            setImageError(result.job.error || 'Не удалось сгенерировать изображение.');
            onPostUpdate(result.post, true);
            notify('error', 'Не удалось сгенерировать изображение');
            return;
          }
          if (result.job.status === 'succeeded') {
            setImageError(null);
            onPostUpdate(result.post, true);
            notify('success', 'Изображение готово');
            return;
          }
        }
        if (result.post.status !== 'generating') {
          onPostUpdate(result.post, true);
          return;
        }
        timer = window.setTimeout(() => void tick(), 650);
      } catch (err) {
        if (cancelled) return;
        failures += 1;
        if (failures >= 6) {
          setImageError(`Не удалось получить статус генерации: ${errorMessage(err)}`);
          return;
        }
        timer = window.setTimeout(() => void tick(), 1300);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [post.id, post.status, onPostUpdate, notify]);

  useEffect(() => {
    if (isPublished) {
      setPublishError(null);
      setExpandedPreview(false);
    }
  }, [isPublished]);

  /* ---------------------- метаданные изображений --------------------- */

  // Проверяем EXIF сразу, как только у поста появляются изображения
  // (в том числе после новой генерации — imagesKey меняется вместе с файлами).
  useEffect(() => {
    const seq = ++exifSeqRef.current;
    setExifError(null);
    if (post.images.length === 0) {
      setExifImages([]);
      setExifLoading(false);
      return;
    }
    setExifImages([]);
    setExifLoading(true);
    api
      .getPostExif(post.id)
      .then((result) => {
        if (exifSeqRef.current !== seq) return;
        setExifImages(result.images);
      })
      .catch((err) => {
        if (exifSeqRef.current !== seq) return;
        setExifImages(null);
        setExifError(errorMessage(err));
      })
      .finally(() => {
        if (exifSeqRef.current !== seq) return;
        setExifLoading(false);
      });
  }, [post.id, imagesKey]);

  useEffect(() => {
    setExifOpen(false);
  }, [post.id]);

  const activeJob = job && (job.status === 'queued' || job.status === 'running') ? job : null;
  const progress = isGenerating
    ? activeJob?.progress ?? (job && job.status !== 'succeeded' && job.status !== 'failed' ? job.progress : 6)
    : 0;
  const stage = isGenerating ? activeJob?.stage || 'Подготовка' : '';
  const stageMessage = isGenerating ? activeJob?.message || 'Передаём задачу в генератор…' : '';

  /* --------------------------- обработчики -------------------------- */

  async function handleGenerateImage() {
    if (isGenerating || startingImage || locked) return;
    setImageError(null);
    setPublishError(null);
    setStartingImage(true);
    try {
      await flushSave();
    } catch (err) {
      const message = errorMessage(err);
      setImageError(message);
      notify('error', message);
      setStartingImage(false);
      return;
    }
    const snapshot = formRef.current;
    if (!snapshot.workflowId) {
      setImageError('Выберите workflow для генерации изображения.');
      setStartingImage(false);
      return;
    }
    if (!snapshot.imagePrompt.trim()) {
      setImageError('Добавьте промпт для изображения.');
      setStartingImage(false);
      return;
    }
    try {
      const result = await api.generateImage(post.id, {
        workflowId: snapshot.workflowId,
        imagePrompt: snapshot.imagePrompt,
        negativePrompt: snapshot.negativePrompt,
      });
      setJob(result.job);
      onPostUpdate(result.post, true);
      notify('info', 'Генерация изображения запущена');
    } catch (err) {
      const message = errorMessage(err);
      setImageError(message);
      notify('error', message);
    } finally {
      setStartingImage(false);
    }
  }

  async function handlePublish() {
    if (isPublishing || isPublished || isGenerating) return;
    setPublishError(null);
    try {
      await flushSave();
    } catch (err) {
      const message = errorMessage(err);
      setPublishError(message);
      notify('error', message);
      return;
    }
    const snapshot = formRef.current;
    if (!snapshot.postText.trim()) {
      setPublishError('Добавьте текст перед публикацией.');
      return;
    }
    if (postRef.current.images.length === 0) {
      setPublishError('Сначала сгенерируйте изображение — без него публикация недоступна.');
      return;
    }
    setPublishing(true);
    try {
      const result = await api.publishPost(post.id, { postText: snapshot.postText });
      onPostUpdate(result.post, true);
      notify('success', result.demoMode ? 'Пост опубликован в демо-режиме' : 'Пост опубликован во ВКонтакте');
    } catch (err) {
      const message = errorMessage(err);
      setPublishError(message);
      notify('error', message);
      try {
        const fresh = await api.getPost(post.id);
        onPostUpdate(fresh.post, true);
      } catch {
        // Ошибка сети — оставляем текущее состояние.
      }
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete() {
    if (isPublishing || deleting) return;
    const ok = await confirm({
      title: 'Удалить пост?',
      message: isPublished
        ? 'Пост будет удалён из панели и истории. Запись во ВКонтакте при этом останется на стене сообщества.'
        : 'Текст, промпт и сгенерированные изображения будут удалены без возможности восстановления.',
      confirmLabel: 'Удалить пост',
      tone: 'danger',
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.deletePost(post.id);
      onPostDeleted(post.id);
      notify('success', 'Пост удалён');
    } catch (err) {
      notify('error', errorMessage(err));
      setDeleting(false);
    }
  }

  function handleCleanup() {
    const cleaned = cleanEditorText(form.postText);
    if (cleaned === form.postText) {
      notify('info', 'Нет подходящих правок для очистки.');
      return;
    }
    setBeforeCleanup(form.postText);
    setForm((prev) => ({ ...prev, postText: cleaned }));
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(form.postText);
      notify('success', 'Текст поста скопирован');
    } catch {
      notify('error', 'Не удалось скопировать текст. Выделите его вручную.');
    }
  }

  async function handleClearExif() {
    if (exifClearing || exifLoading || isGenerating || locked || !imageReady) return;
    const beforeBytes = (exifImages ?? []).reduce((sum, image) => sum + image.report.metadataBytes, 0);
    const count = postRef.current.images.length;
    const ok = await confirm({
      title: 'Очистить метаданные?',
      message: `Из ${count === 1 ? 'изображения' : 'всех изображений'} поста (${count}) будут удалены EXIF, GPS, XMP, IPTC и текстовые метаданные${
        beforeBytes > 0 ? ` — ${formatBytes(beforeBytes)}` : ''
      }. Сама картинка не изменится, отменить очистку нельзя.`,
      confirmLabel: 'Очистить метаданные',
    });
    if (!ok) return;
    setExifClearing(true);
    setExifError(null);
    try {
      const result = await api.clearPostExif(postRef.current.id);
      setExifImages(result.images);
      onPostUpdate(result.post, true);
      setExifOpen(true);
      const remaining = result.images.reduce((sum, image) => sum + image.report.metadataBytes, 0);
      if (remaining > 0) {
        notify('info', 'Часть метаданных очистить не удалось — проверьте отчёт');
      } else {
        notify('success', 'Метаданные изображения очищены');
      }
    } catch (err) {
      const message = errorMessage(err);
      setExifError(message);
      notify('error', message);
    } finally {
      setExifClearing(false);
    }
  }

  /* ----------------------------- разметка --------------------------- */

  const effectiveStatus: PostStatus = publishing && !isPublished ? 'publishing' : post.status;
  const meta = statusMeta(effectiveStatus);
  const textReady = form.postText.trim().length > 0;
  const imageReady = post.images.length > 0;
  const workflowReady = Boolean(form.workflowId);
  const canGenerateImage =
    !isGenerating && !startingImage && !locked && Boolean(form.imagePrompt.trim()) && Boolean(form.workflowId);
  const canPublish =
    textReady && imageReady && !isGenerating && !isPublishing && !isPublished && post.status !== 'generating';
  const previewClamped = !expandedPreview && form.postText.length > 460;
  const selectedWorkflow = workflows.find((item) => item.id === form.workflowId) ?? null;

  const exifBusy = exifLoading || isGenerating;
  const exifChecked = exifImages !== null && !exifBusy && !exifError;
  const exifMetadataBytes = (exifImages ?? []).reduce((sum, image) => sum + image.report.metadataBytes, 0);
  const exifHasMetadata = exifMetadataBytes > 0;
  const canClearExif =
    imageReady && !locked && !isGenerating && !exifClearing && !exifLoading && !exifError && exifHasMetadata;
  const exifSummary = exifBusy
    ? isGenerating
      ? 'После генерации проверим новый файл'
      : 'Проверяем метаданные…'
    : exifError
      ? `Не удалось проверить: ${exifError}`
      : exifHasMetadata
        ? `Найдены метаданные: ${formatBytes(exifMetadataBytes)} — их можно очистить перед публикацией`
        : 'Метаданные не найдены — изображение чистое';

  return (
    <div className="editor">
      <div className="editor-head">
        <div className="editor-head__left">
          <button type="button" className="back-link" onClick={onBackToComposer}>
            <ArrowLeft size={15} /> К созданию поста
          </button>
          <div className="editor-title-row">
            <h1 className="page-title page-title--md">Редактор поста</h1>
            <Badge tone={meta.tone} dot>
              {meta.label}
            </Badge>
          </div>
          <p className="editor-topic" title={post.topic}>
            {post.topic}
          </p>
        </div>

        <div className="editor-head__actions">
          {!isPublished ? (
            saveState === 'error' ? (
              <span className="save-status save-status--error" title={saveError ?? undefined}>
                <AlertTriangle size={14} />
                Не сохранено
                <button type="button" className="link-btn link-btn--danger" onClick={retrySave}>
                  Повторить
                </button>
              </span>
            ) : saveState === 'saved' ? (
              <span className="save-status save-status--saved">
                <Check size={14} /> Сохранено
              </span>
            ) : (
              <span className="save-status save-status--saving">
                <Spinner size={14} /> Сохраняем…
              </span>
            )
          ) : null}
          <button type="button" className="btn btn--ghost btn--sm" onClick={handleCopy} disabled={!textReady}>
            <Copy size={15} /> <span className="hide-sm">Копировать</span>
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm btn--danger-text"
            onClick={() => void handleDelete()}
            disabled={isPublishing || deleting}
          >
            {deleting ? <Spinner size={15} /> : <Trash2 size={15} />} <span className="hide-sm">Удалить</span>
          </button>
        </div>
      </div>

      {isPublished ? (
        <div className="published-banner">
          <div className="published-banner__icon">
            <CheckCircle2 size={24} />
          </div>
          <div className="published-banner__text">
            <strong>Пост опубликован</strong>
            <span>
              {formatDateTime(post.publishedAt)}
              {post.vkPostId ? ` · ID записи ${post.vkPostId}` : ''}
              {simulated ? ' · демо-режим, ссылка условная' : ''}
            </span>
            {simulated && post.vkPostUrl ? <code className="published-banner__url">{post.vkPostUrl}</code> : null}
          </div>
          <div className="published-banner__actions">
            {!simulated && post.vkPostUrl ? (
              <a className="btn btn--primary-soft btn--sm" href={post.vkPostUrl} target="_blank" rel="noreferrer">
                Открыть во ВКонтакте <ExternalLink size={14} />
              </a>
            ) : null}
            <button type="button" className="btn btn--secondary btn--sm" onClick={onBackToComposer}>
              <Sparkles size={14} /> Новый пост
            </button>
          </div>
        </div>
      ) : null}

      {simulated && !isPublished ? (
        <Callout tone="info" icon={<Sparkles size={17} />} className="editor-demo-note">
          <div className="callout-row">
            <span>
              Демо-режим: изображение и публикация имитируются, запись не появится во ВКонтакте.
            </span>
            <button type="button" className="link-btn" onClick={onBackToComposer}>
              К созданию поста
            </button>
          </div>
        </Callout>
      ) : null}

      <div className="editor-grid">
        {/* ------------------------- Левая колонка ------------------------ */}
        <div className="editor-main">
          <section className="panel editor-card">
            <div className="editor-card__head">
              <div className="editor-card__title">
                <span className="editor-card__icon">
                  <Type size={17} />
                </span>
                <div>
                  <h2>Текст поста</h2>
                  <p>
                    {post.length === 'manual' ? 'Ручной ввод' : <>
                      {lengthLabel(post.length)} · {lengthChars(post.length)} ·{' '}
                      {post.useSystemPrompt ? 'с системным промптом' : 'без системного промпта'}
                    </>}
                  </p>
                </div>
              </div>
              <span className="editor-card__counter">{form.postText.length} знаков</span>
            </div>
            <textarea
              className="textarea editor-textarea"
              value={form.postText}
              onChange={(event) => {
                const value = event.target.value;
                setBeforeCleanup(null);
                setForm((prev) => ({ ...prev, postText: value }));
              }}
              placeholder="Напишите или вставьте текст поста."
              rows={14}
              maxLength={20000}
              disabled={locked}
              aria-label="Текст поста"
            />
            {!locked && (
              <div className="settings-actions-row">
                {beforeCleanup === null ? (
                  <button type="button" className="btn btn--secondary btn--sm" onClick={handleCleanup}
                    disabled={!textReady || saveState === 'saving'}>
                    <Eraser size={15} /> Очистить текст
                  </button>
                ) : (
                  <button type="button" className="btn btn--secondary btn--sm" disabled={saveState === 'saving'}
                    onClick={() => {
                      setForm((prev) => ({ ...prev, postText: beforeCleanup }));
                      setBeforeCleanup(null);
                    }}>
                    <Undo2 size={15} /> Отменить очистку
                  </button>
                )}
                <span className="settings-actions-row__hint">
                  {beforeCleanup === null
                    ? 'Убрать шаблонные фразы, разметку и скрытые символы, заменить тире на дефисы вне числовых диапазонов.'
                    : 'Текст очищен. Отменить можно до следующей ручной правки.'}
                </span>
              </div>
            )}
            <div className="editor-card__foot">
              <span>
                {saveState === 'error'
                  ? `Не удалось сохранить: ${saveError}`
                  : isPublished
                    ? 'Опубликованный пост нельзя редактировать — создайте новый.'
                    : 'Изменения сохраняются автоматически.'}
              </span>
            </div>
          </section>

          <section className="panel editor-card">
            <div className="editor-card__head">
              <div className="editor-card__title">
                <span className="editor-card__icon editor-card__icon--blue">
                  <ImageIcon size={17} />
                </span>
                <div>
                  <h2>Иллюстрация</h2>
                  <p>Промпт подставится в выбранный workflow и уйдёт в ComfyUI по HTTP API</p>
                </div>
              </div>
              {post.images.length > 0 ? (
                <span className="editor-card__counter">
                  {post.images.length} {post.images.length === 1 ? 'изображение' : 'изображения'}
                </span>
              ) : null}
            </div>

            <div className="field">
              <div className="field__label-row">
                <label className="field__label" htmlFor="editor-image-prompt">
                  Промпт для изображения
                </label>
                <span className="field__optional">на английском · 35–70 слов</span>
              </div>
              <textarea
                id="editor-image-prompt"
                ref={imagePromptRef}
                className="textarea prompt-textarea"
                value={form.imagePrompt}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((prev) => ({ ...prev, imagePrompt: value }));
                }}
                placeholder="Describe the scene, subject, composition, lighting, colors and style…"
                rows={5}
                maxLength={5000}
                disabled={locked}
              />
              <span className="field__hint">
                Опишите объект, окружение, свет, палитру и настроение. Горизонтальная композиция 16:9 лучше
                смотрится в ленте ВКонтакте.
              </span>
            </div>

            <div className="negative-block">
              <button
                type="button"
                className="negative-toggle"
                onClick={() => setShowNegative((value) => !value)}
                aria-expanded={showNegative}
              >
                <span>
                  Негативный промпт
                  <span className="negative-toggle__hint">
                    {form.negativePrompt.trim() ? 'задан' : 'не задан'}
                  </span>
                </span>
                {showNegative ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
              {showNegative ? (
                <textarea
                  className="textarea prompt-textarea prompt-textarea--sm"
                  value={form.negativePrompt}
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((prev) => ({ ...prev, negativePrompt: value }));
                  }}
                  placeholder="text, watermark, logo, blurry, low quality…"
                  rows={2}
                  maxLength={3000}
                  disabled={locked}
                  aria-label="Негативный промпт"
                />
              ) : null}
            </div>

            <div className="field">
              <div className="field__label-row">
                <label className="field__label" htmlFor="editor-workflow">
                  Workflow
                </label>
                <button
                  type="button"
                  className="link-btn link-btn--muted"
                  onClick={onOpenWorkflows}
                  disabled={locked}
                >
                  <Layers size={13} /> Библиотека workflow
                </button>
              </div>
              {workflows.length > 0 ? (
                <select
                  id="editor-workflow"
                  className="select"
                  value={form.workflowId ?? ''}
                  onChange={(event) => {
                    const value = event.target.value || null;
                    setForm((prev) => ({ ...prev, workflowId: value }));
                  }}
                  disabled={locked || isGenerating}
                >
                  {workflows.length === 0 ? <option value="">Нет доступных workflow</option> : null}
                  {workflows.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.format.toUpperCase()} · узел {item.promptNodeId}
                      {item.format === 'ui' ? ' · не поддерживается' : ''}
                      {item.isDefault ? ' · по умолчанию' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <Callout tone="warning" icon={<AlertTriangle size={17} />}>
                  <div className="callout-stack">
                    <span>В библиотеке нет workflow — без него изображение не сгенерировать.</span>
                    <div className="callout-actions">
                      <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenWorkflows}>
                        <Layers size={14} /> Добавить workflow
                      </button>
                    </div>
                  </div>
                </Callout>
              )}
              {selectedWorkflow ? (
                <span className="field__hint">
                  {selectedWorkflow.nodeCount} узлов · промпт: узел {selectedWorkflow.promptNodeId} ({selectedWorkflow.promptInput})
                  {selectedWorkflow.negativeNodeId
                    ? ` · негатив: узел ${selectedWorkflow.negativeNodeId} (${selectedWorkflow.negativeInput ?? '—'})`
                    : ' · без негативного промпта'}
                </span>
              ) : null}
              {selectedWorkflow?.format === 'ui' ? (
                <Callout tone="warning" icon={<AlertTriangle size={17} />}>
                  <div className="callout-stack">
                    <span>
                      Workflow «{selectedWorkflow.name}» сохранён в UI-формате, а HTTP API ComfyUI принимает только
                      API-формат. Откройте граф в ComfyUI, выберите File → Export (API) и загрузите файл заново.
                    </span>
                  </div>
                </Callout>
              ) : null}
            </div>

            {isGenerating ? (
              <div className="gen-progress" role="status" aria-live="polite">
                <div className="gen-progress__top">
                  <span className="gen-progress__stage">
                    <Spinner size={16} /> {stage}
                  </span>
                  <span className="gen-progress__percent">{progress}%</span>
                </div>
                <div className="gen-progress__bar">
                  <div className="gen-progress__fill" style={{ width: `${Math.max(4, progress)}%` }} />
                </div>
                <div className="gen-progress__message">{stageMessage}</div>
              </div>
            ) : null}

            {imageError && !isGenerating ? (
              <Callout tone="error" icon={<AlertTriangle size={17} />}>
                <div className="callout-stack">
                  <span>{imageError}</span>
                  <span className="callout-hint">
                    Проверьте настройки ComfyUI и workflow или попробуйте запустить генерацию ещё раз.
                  </span>
                </div>
              </Callout>
            ) : null}

            <div className="generate-row">
              <button
                type="button"
                className="btn btn--primary btn--lg"
                onClick={() => void handleGenerateImage()}
                disabled={!canGenerateImage}
              >
                {isGenerating || startingImage ? <Spinner size={18} /> : <WandSparkles size={18} />}
                {isGenerating
                  ? 'Генерируем изображение…'
                  : post.images.length > 0
                    ? 'Перегенерировать изображение'
                    : 'Сгенерировать изображение'}
              </button>
              <span className="generate-row__hint">
                {isPublished
                  ? 'Пост опубликован'
                  : isGenerating
                    ? 'Обычно занимает от 10 секунд. Можно продолжать редактировать текст.'
                    : simulated
                      ? 'В демо-режиме займёт пару секунд'
                      : !workflowReady
                        ? 'Сначала добавьте workflow в библиотеку'
                        : !form.imagePrompt.trim()
                          ? 'Заполните промпт для изображения'
                          : 'Новое изображение заменит предыдущее после успешной генерации'}
              </span>
            </div>

            {post.images.length > 0 ? (
              <div className={cx('result-media', isGenerating && 'is-updating')}>
                <img src={post.images[0].url} alt="Сгенерированное изображение для поста" />
                <div className="result-media__chips">
                  <span className="media-chip">
                    <CheckCircle2 size={13} /> {isGenerating ? 'Обновляется…' : 'Изображение готово'}
                  </span>
                  {post.images.length > 1 ? (
                    <span className="media-chip">+{post.images.length - 1} ещё</span>
                  ) : null}
                </div>
                {isGenerating ? (
                  <div className="result-media__overlay">
                    <Spinner size={26} />
                    <span>Создаём новую версию…</span>
                  </div>
                ) : null}
              </div>
            ) : isGenerating ? (
              <div className="result-placeholder result-placeholder--loading">
                <div className="result-placeholder__glow" />
                <Spinner size={28} />
                <strong>Создаём иллюстрацию…</strong>
                <span>Изображение появится здесь, как только ComfyUI закончит генерацию.</span>
                <div className="result-placeholder__lines">
                  <span />
                  <span />
                </div>
              </div>
            ) : (
              <div className="result-placeholder">
                <div className="result-placeholder__icon">
                  <ImageIcon size={26} />
                </div>
                <strong>Иллюстрация появится здесь</strong>
                <span>
                  Проверьте промпт и нажмите «Сгенерировать изображение». Результат сразу попадёт в превью
                  ВКонтакте справа.
                </span>
              </div>
            )}

            {post.images.length > 1 ? (
              <div className="result-thumbs">
                {post.images.map((image) => (
                  <div className="result-thumb" key={image.url}>
                    <img src={image.url} alt="" />
                  </div>
                ))}
              </div>
            ) : null}

            {imageReady ? (
              <div className={cx('exif-panel', exifOpen && 'is-open')}>
                <div className="exif-panel__head">
                  <span
                    className={cx(
                      'exif-panel__icon',
                      !exifBusy && !exifError && exifHasMetadata && 'is-warn',
                      !exifBusy && !exifError && !exifHasMetadata && 'is-clean',
                    )}
                  >
                    {exifBusy ? (
                      <RefreshCw size={16} className="spin" />
                    ) : exifError ? (
                      <AlertTriangle size={16} />
                    ) : exifHasMetadata ? (
                      <ShieldAlert size={16} />
                    ) : (
                      <ShieldCheck size={16} />
                    )}
                  </span>
                  <div className="exif-panel__titles">
                    <strong>Метаданные изображения</strong>
                    <span className={cx('exif-panel__summary', exifError && 'is-error')}>{exifSummary}</span>
                  </div>
                  <div className="exif-panel__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => setExifOpen((value) => !value)}
                      aria-expanded={exifOpen}
                    >
                      <Eye size={14} /> {exifOpen ? 'Скрыть' : 'Просмотреть EXIF'}
                    </button>
                    {!isPublished ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() => void handleClearExif()}
                        disabled={!canClearExif}
                        title={
                          exifHasMetadata
                            ? 'Удалить EXIF, GPS, XMP, IPTC и текстовые метаданные'
                            : 'В изображениях нет метаданных для очистки'
                        }
                      >
                        {exifClearing ? <Spinner size={14} /> : <Eraser size={14} />}
                        {exifClearing ? 'Очищаем…' : 'Очистить EXIF'}
                      </button>
                    ) : null}
                  </div>
                </div>

                {exifOpen ? (
                  <div className="exif-panel__body">
                    {exifError && !exifImages ? (
                      <Callout tone="error" icon={<AlertTriangle size={17} />}>
                        <div className="callout-stack">
                          <span>{exifError}</span>
                          <span className="callout-hint">
                            Если файл изображения повреждён или удалён, сгенерируйте картинку заново.
                          </span>
                        </div>
                      </Callout>
                    ) : exifLoading || !exifImages ? (
                      <div className="exif-empty">
                        <Spinner size={16} /> Проверяем файл…
                      </div>
                    ) : (
                      exifImages.map((image) => (
                        <div className="exif-image" key={`${image.index}-${image.url}`}>
                          <div className="exif-image__head">
                            <span className="exif-image__name">
                              {exifImages.length > 1
                                ? `Изображение ${image.index + 1}${
                                    image.originalFilename ? ` · ${image.originalFilename}` : ''
                                  }`
                                : image.originalFilename || 'Изображение'}
                            </span>
                            <span
                              className={cx(
                                'exif-badge',
                                image.report.hasMetadata ? 'exif-badge--warn' : 'exif-badge--clean',
                              )}
                            >
                              {image.report.hasMetadata
                                ? `Метаданные: ${formatBytes(image.report.metadataBytes)}`
                                : 'Метаданных нет'}
                            </span>
                          </div>
                          <div className="exif-groups">
                            {image.report.groups.map((group) => {
                              const fields = image.report.fields.filter((field) => field.group === group);
                              if (fields.length === 0) return null;
                              return (
                                <div className="exif-group" key={group}>
                                  <div className="exif-group__title">{exifGroupLabel(group)}</div>
                                  <dl className="exif-fields">
                                    {fields.map((field, fieldIndex) => (
                                      <div className="exif-field" key={`${field.label}-${fieldIndex}`}>
                                        <dt>{field.label}</dt>
                                        <dd>{field.value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>

        {/* ------------------------- Правая колонка ------------------------ */}
        <aside className="editor-side">
          <section className="panel vk-preview">
            <div className="vk-preview__head">
              <h2>Превью в VK</h2>
              <span className="mini-tag">предпросмотр</span>
            </div>

            <div className="vk-post">
              <div className="vk-post__top">
                <Avatar community={community} size="md" />
                <div className="vk-post__author">
                  <div className="vk-post__name">
                    {community.name}
                    {community.isDemo ? <span className="mini-tag mini-tag--violet">демо</span> : null}
                  </div>
                  <div className="vk-post__time">только что · сообщество</div>
                </div>
                <MoreHorizontal size={18} className="vk-post__more" />
              </div>

              {form.postText.trim() ? (
                <div className={cx('vk-post__text-wrap', previewClamped && 'is-clamped')}>
                  <div className="vk-post__text">{form.postText}</div>
                  {form.postText.length > 460 ? (
                    <button
                      type="button"
                      className="vk-post__expand"
                      onClick={() => setExpandedPreview((value) => !value)}
                    >
                      {expandedPreview ? 'Свернуть' : 'Показать полностью…'}
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="vk-post__text vk-post__text--empty">Текст поста появится здесь…</div>
              )}

              {imageReady ? (
                <div className="vk-post__media">
                  <img src={post.images[0].url} alt="Иллюстрация к посту" />
                  {isGenerating ? (
                    <div className="vk-post__media-overlay">
                      <Spinner size={22} /> Обновляем…
                    </div>
                  ) : null}
                  {post.images.length > 1 ? (
                    <span className="vk-post__media-count">1 / {post.images.length}</span>
                  ) : null}
                </div>
              ) : (
                <div className={cx('vk-post__media', 'vk-post__media--empty', isGenerating && 'is-loading')}>
                  {isGenerating ? <Spinner size={22} /> : <ImageIcon size={26} />}
                  <span>{isGenerating ? 'Рисуем иллюстрацию…' : 'Иллюстрация появится после генерации'}</span>
                </div>
              )}

              <div className="vk-post__actions" aria-hidden="true">
                <span>
                  <Heart size={16} /> Нравится
                </span>
                <span>
                  <MessageCircle size={16} /> Комментировать
                </span>
                <span>
                  <Share2 size={16} /> Поделиться
                </span>
              </div>
            </div>
          </section>

          <section className="panel publish-card">
            <div className="publish-card__head">
              <span className="publish-card__icon">
                <Send size={17} />
              </span>
              <div>
                <h2>Публикация</h2>
                <p>{showAutomatic ? 'Вручную или через панель' : 'Вручную, без ключа VK'}</p>
              </div>
            </div>

            <ul className="publish-checks">
              <li className={cx(textReady && 'is-done')}>
                <span className="publish-checks__mark">
                  {textReady ? <CheckCircle2 size={17} /> : <span className="check-dot" />}
                </span>
                <div>
                  <strong>Текст поста</strong>
                  <span>{textReady ? `${form.postText.trim().length} знаков` : 'Добавьте текст'}</span>
                </div>
              </li>
              <li className={cx(imageReady && 'is-done', isGenerating && 'is-loading')}>
                <span className="publish-checks__mark">
                  {imageReady ? (
                    <CheckCircle2 size={17} />
                  ) : isGenerating ? (
                    <Spinner size={16} />
                  ) : (
                    <span className="check-dot" />
                  )}
                </span>
                <div>
                  <strong>Иллюстрация</strong>
                  <span>
                    {imageReady
                      ? 'Готова к публикации'
                      : isGenerating
                        ? 'Генерируется…'
                        : 'Ещё не создана'}
                  </span>
                </div>
              </li>
              <li className={cx(workflowReady && 'is-done')}>
                <span className="publish-checks__mark">
                  {workflowReady ? <CheckCircle2 size={17} /> : <span className="check-dot" />}
                </span>
                <div>
                  <strong>Workflow</strong>
                  <span>{selectedWorkflow ? selectedWorkflow.name : 'Не выбран'}</span>
                </div>
              </li>
              <li
                className={cx(
                  exifChecked && (exifHasMetadata ? 'is-warn' : 'is-done'),
                  (exifLoading || isGenerating) && 'is-loading',
                  exifError && 'is-error',
                )}
              >
                <span className="publish-checks__mark">
                  {!imageReady ? (
                    <span className="check-dot" />
                  ) : isGenerating || exifLoading ? (
                    <Spinner size={16} />
                  ) : exifError ? (
                    <AlertTriangle size={16} />
                  ) : exifHasMetadata ? (
                    <ShieldAlert size={16} />
                  ) : (
                    <ShieldCheck size={17} />
                  )}
                </span>
                <div>
                  <strong>Метаданные (EXIF)</strong>
                  <span>
                    {!imageReady
                      ? 'Появятся вместе с изображением'
                      : isGenerating
                        ? 'Обновятся после генерации'
                        : exifLoading
                          ? 'Проверяем…'
                          : exifError
                            ? 'Не удалось проверить'
                            : exifHasMetadata
                              ? `Найдены: ${formatBytes(exifMetadataBytes)} — можно очистить`
                              : 'Метаданных нет — файл чистый'}
                  </span>
                </div>
              </li>
            </ul>

            {!isPublished && (
              <>
                <button type="button" className={cx('btn btn--lg btn--block', showAutomatic ? 'btn--secondary' : 'btn--primary')}
                  disabled={!textReady || isGenerating || startingImage || isPublishing || exifClearing}
                  onClick={() => setManualOpen(true)}>
                  <Copy size={17} /> Опубликовать вручную
                </button>
                <p className="publish-note">Превью с очищенным текстом{imageReady ? ' и фото без метаданных' : ''}. Отправка в VK — вручную.</p>
              </>
            )}

            {publishError && !isPublished ? (
              <Callout tone="error" icon={<AlertTriangle size={17} />}>
                <div className="callout-stack">
                  <span>{publishError}</span>
                  <span className="callout-hint">
                    Текст и изображение сохранены. Исправьте причину и попробуйте опубликовать снова.
                  </span>
                </div>
              </Callout>
            ) : null}

            {isPublished ? (
              <div className="publish-done">
                <div className="publish-done__row">
                  <CheckCircle2 size={18} />
                  <span>
                    Опубликовано {formatDateTime(post.publishedAt)}
                    {simulated ? ' (демо)' : ''}
                  </span>
                </div>
                {!simulated && post.vkPostUrl ? (
                  <a className="btn btn--primary btn--block" href={post.vkPostUrl} target="_blank" rel="noreferrer">
                    Открыть запись во ВКонтакте <ExternalLink size={16} />
                  </a>
                ) : null}
                <button type="button" className="btn btn--secondary btn--block" onClick={onBackToComposer}>
                  <Sparkles size={16} /> Создать новый пост
                </button>
                <button type="button" className="btn btn--ghost btn--block" onClick={onOpenHistory}>
                  Вся история постов
                </button>
              </div>
            ) : showAutomatic ? (
              <>
                <button
                  type="button"
                  className="btn btn--primary btn--lg btn--block publish-btn"
                  onClick={() => void handlePublish()}
                  disabled={!canPublish}
                >
                  {isPublishing ? <Spinner size={18} /> : <Send size={18} />}
                  {isPublishing ? 'Публикуем…' : 'Опубликовать во ВКонтакте'}
                </button>
                {simulated ? (
                  <p className="publish-note">
                    <Sparkles size={13} /> Демо-режим: запись не появится во ВКонтакте, ссылка будет условной.
                  </p>
                ) : (
                  <p className="publish-note">
                    Перед отправкой проверьте текст и картинку в превью. После публикации пост станет доступен
                    только для просмотра.
                  </p>
                )}
              </>
            ) : null}
          </section>
        </aside>
      </div>
      {manualOpen && (
        <ManualPublishModal community={community} text={form.postText} images={post.images} onClose={() => setManualOpen(false)} />
      )}
    </div>
  );
}
