import { useCallback, useEffect, useRef, useState } from 'react';
import {
  History as HistoryIcon,
  Plus,
  Settings2,
  Sparkles,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { api, errorMessage } from './api';
import { CommunityAccessModal } from './components/CommunityAccessModal';
import { Composer, type GeneratePostPayload } from './components/Composer';
import { ConfirmDialog, type ConfirmOptions } from './components/ConfirmDialog';
import { Editor } from './components/Editor';
import { History } from './components/History';
import { Onboarding } from './components/Onboarding';
import { SetupWizard } from './components/SetupWizard';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { Toasts, type ToastItem, type ToastType } from './components/Toasts';
import { Avatar, Badge, Spinner } from './components/ui';
import { WorkflowModal } from './components/WorkflowModal';
import { WorkflowsPage } from './components/WorkflowsPage';
import type { Community, Post, PublicSettings, Workflow } from './types';
import { cx } from './utils';

type WorkspaceMode = 'composer' | 'editor' | 'history';
type View = 'workspace' | 'workflows';
type WorkflowModalState = { mode: 'add' } | { mode: 'edit'; workflow: Workflow } | null;

interface StoredLast {
  communityId?: string;
  postId?: string | null;
}

function readLast(): StoredLast {
  try {
    const raw = localStorage.getItem('genpanel:last');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredLast;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <div className="brand-mark" aria-hidden="true">
      <Sparkles size={size} strokeWidth={2.4} />
    </div>
  );
}

export default function App() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [communities, setCommunities] = useState<Community[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [demoCommunity, setDemoCommunity] = useState<Community | null>(null);

  const [view, setView] = useState<View>('workspace');
  const [selectedCommunityId, setSelectedCommunityId] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('composer');
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const postsReqRef = useRef(0);

  const [addCommunityOpen, setAddCommunityOpen] = useState(false);
  const [setupStep, setSetupStep] = useState<number | null>(null);
  const [startWithVk, setStartWithVk] = useState(false);
  function finishSetup() {
    setSetupStep(null);
    try { localStorage.setItem('genpanel:setup', 'done'); } catch { /* Хранилище недоступно */ }
  }
  const [tokenCommunity, setTokenCommunity] = useState<Community | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workflowModal, setWorkflowModal] = useState<WorkflowModalState>(null);
  const [confirmState, setConfirmState] = useState<{ options: ConfirmOptions; resolve: (value: boolean) => void } | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [demoStarting, setDemoStarting] = useState(false);

  /* ---------------------------- уведомления --------------------------- */

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (type: ToastType, message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
      window.setTimeout(() => dismissToast(id), type === 'error' ? 7000 : 4500);
    },
    [dismissToast],
  );

  const askConfirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setConfirmState({ options, resolve });
      }),
    [],
  );

  function resolveConfirm(value: boolean) {
    confirmState?.resolve(value);
    setConfirmState(null);
  }

  /* ----------------------------- загрузка ----------------------------- */

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.bootstrap();
      const last = readLast();
      const storedCommunity = data.communities.find((item) => item.id === last.communityId);
      const communityId = storedCommunity?.id ?? data.communities[0]?.id ?? null;

      let loadedPosts: Post[] = [];
      if (communityId) {
        try {
          loadedPosts = (await api.listPosts(communityId)).posts;
        } catch {
          loadedPosts = [];
        }
      }
      const restoredPost = last.postId ? loadedPosts.find((post) => post.id === last.postId) : undefined;

      setSettings(data.settings);
      if (!data.communities.length) {
        try {
          if (!localStorage.getItem('genpanel:setup')) setSetupStep(0);
        } catch { setSetupStep(0); }
      }
      setCommunities(data.communities);
      setWorkflows(data.workflows);
      setDemoCommunity(data.demoCommunity);
      setSelectedCommunityId(communityId);
      setPosts(loadedPosts);
      setSelectedPostId(restoredPost?.id ?? null);
      setWorkspaceMode(restoredPost ? 'editor' : 'composer');
      setView('workspace');
      setPostsLoading(false);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Запоминаем последнее открытое сообщество и пост.
  useEffect(() => {
    if (!selectedCommunityId) return;
    const payload: StoredLast = {
      communityId: selectedCommunityId,
      postId: view === 'workspace' && workspaceMode === 'editor' ? selectedPostId : null,
    };
    try {
      localStorage.setItem('genpanel:last', JSON.stringify(payload));
    } catch {
      // localStorage может быть недоступен — не критично.
    }
  }, [selectedCommunityId, selectedPostId, view, workspaceMode]);

  /* ----------------------------- посты -------------------------------- */

  const loadPostsFor = useCallback(
    async (communityId: string, showLoader = true) => {
      const seq = ++postsReqRef.current;
      if (showLoader) setPostsLoading(true);
      try {
        const result = await api.listPosts(communityId);
        if (seq !== postsReqRef.current) return;
        setPosts(result.posts);
      } catch (err) {
        if (seq === postsReqRef.current) notify('error', errorMessage(err));
      } finally {
        if (seq === postsReqRef.current) setPostsLoading(false);
      }
    },
    [notify],
  );

  const selectedCommunity = communities.find((item) => item.id === selectedCommunityId) ?? null;
  const selectedPost = posts.find((item) => item.id === selectedPostId) ?? null;

  const onPostUpdate = useCallback((updated: Post, silent = false) => {
    setPosts((prev) => {
      const exists = prev.some((item) => item.id === updated.id);
      if (exists) return prev.map((item) => (item.id === updated.id ? updated : item));
      return silent ? prev : [updated, ...prev];
    });
  }, []);

  const onPostDeleted = useCallback((postId: string) => {
    setPosts((prev) => prev.filter((item) => item.id !== postId));
    setSelectedPostId(null);
    setWorkspaceMode('history');
  }, []);

  function resetWorkspaceSelection() {
    setSelectedPostId(null);
    setWorkspaceMode('composer');
    setView('workspace');
  }

  function handleSelectCommunity(id: string) {
    if (id === selectedCommunityId) {
      if (view !== 'workspace') setView('workspace');
      return;
    }
    setSelectedCommunityId(id);
    setPosts([]);
    resetWorkspaceSelection();
    void loadPostsFor(id);
  }

  async function handleGenerate(payload: GeneratePostPayload) {
    if (!selectedCommunity) throw new Error('Сообщество не выбрано.');
    const manual = 'postText' in payload;
    const result = manual
      ? await api.createDraft(selectedCommunity.id, payload)
      : await api.generatePost(selectedCommunity.id, payload);
    setPosts((prev) => [result.post, ...prev.filter((item) => item.id !== result.post.id)]);
    setSelectedPostId(result.post.id);
    setWorkspaceMode('editor');
    setView('workspace');
    notify('success', result.demoMode ? 'Черновик готов — демо-режим' : manual ? 'Черновик создан' : 'Пост сгенерирован');
  }

  async function handleOpenPost(postId: string) {
    setSelectedPostId(postId);
    setWorkspaceMode('editor');
    setView('workspace');
    try {
      const result = await api.getPost(postId);
      onPostUpdate(result.post, true);
    } catch (err) {
      notify('error', errorMessage(err));
      setSelectedPostId(null);
      setWorkspaceMode('history');
    }
  }

  function handleOpenHistory() {
    if (!selectedCommunity) return;
    setView('workspace');
    setWorkspaceMode('history');
    setSelectedPostId(null);
    void loadPostsFor(selectedCommunity.id, posts.length === 0);
  }

  function handleOpenComposer() {
    setView('workspace');
    setWorkspaceMode('composer');
    setSelectedPostId(null);
  }

  /* --------------------------- сообщества ----------------------------- */

  async function handleDeleteCommunity(community: Community) {
    const ok = await askConfirm({
      title: `Удалить «${community.name}»?`,
      message: community.isDemo
        ? 'Демо-паблик и все его посты будут удалены из панели. Демо-режим при этом останется включённым — паблик можно создать заново.'
        : 'Паблик будет удалён из панели вместе со всеми постами и изображениями. Записи, уже опубликованные во ВКонтакте, останутся на стене сообщества, а ключ доступа будет удалён из базы.',
      confirmLabel: 'Удалить паблик',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.deleteCommunity(community.id);
      const remaining = communities.filter((item) => item.id !== community.id);
      setCommunities(remaining);
      if (demoCommunity?.id === community.id) setDemoCommunity(null);
      if (selectedCommunityId === community.id) {
        const next = remaining[0] ?? null;
        postsReqRef.current += 1;
        setSelectedCommunityId(next?.id ?? null);
        setPosts([]);
        setPostsLoading(false);
        setSelectedPostId(null);
        setWorkspaceMode('composer');
        setView('workspace');
        if (next) void loadPostsFor(next.id);
      }
      notify('success', `Паблик «${community.name}» удалён из панели`);
    } catch (err) {
      notify('error', errorMessage(err));
    }
  }

  function handleCommunityAdded(community: Community) {
    finishSetup();
    setStartWithVk(false);
    setAddCommunityOpen(false);
    setCommunities((prev) => [...prev.filter((item) => item.id !== community.id), community]);
    setSelectedCommunityId(community.id);
    setPosts([]);
    resetWorkspaceSelection();
    void loadPostsFor(community.id);
    notify('success', `Паблик «${community.name}» добавлен`);
  }

  async function handleSavePrompt(systemPrompt: string | null) {
    if (!selectedCommunity) return;
    const { community } = await api.updateCommunity(selectedCommunity.id, { systemPrompt });
    setCommunities((prev) => prev.map((item) => item.id === community.id ? community : item));
    if (community.isDemo) setDemoCommunity(community);
    notify('success', `Промпт для паблика «${community.name}» сохранён`);
  }

  async function handlePinWorkflow(workflowId: string | null) {
    if (!selectedCommunity) return;
    const communityId = selectedCommunity.id;
    try {
      const result = await api.updateCommunity(communityId, { defaultWorkflowId: workflowId });
      setCommunities((prev) => prev.map((item) => (item.id === result.community.id ? result.community : item)));
      if (demoCommunity?.id === result.community.id) setDemoCommunity(result.community);
      const pinned = workflowId ? workflows.find((item) => item.id === workflowId) ?? null : null;
      notify(
        'success',
        pinned
          ? `Workflow «${pinned.name}» закреплён за пабликом «${result.community.name}»`
          : 'Закрепление снято — паблик использует основной workflow',
      );
    } catch (err) {
      notify('error', errorMessage(err));
    }
  }

  /* -------------------------- демо и настройки ------------------------ */

  const startDemo = useCallback(async (): Promise<Community | null> => {
    setDemoStarting(true);
    try {
      const result = await api.startDemo();
      finishSetup();
      setSettings(result.settings);
      setCommunities((prev) => {
        const exists = prev.some((item) => item.id === result.community.id);
        return exists ? prev.map((item) => (item.id === result.community.id ? result.community : item)) : [...prev, result.community];
      });
      setDemoCommunity(result.community);
      setSelectedCommunityId(result.community.id);
      setPosts([]);
      setSelectedPostId(null);
      setWorkspaceMode('composer');
      setView('workspace');
      notify('success', 'Демо-режим включён — можно создавать посты без ключей и ComfyUI');
      await loadPostsFor(result.community.id);
      return result.community;
    } catch (err) {
      notify('error', errorMessage(err));
      return null;
    } finally {
      setDemoStarting(false);
    }
  }, [loadPostsFor, notify]);

  const handleSettingsChanged = useCallback(
    (next: PublicSettings) => {
      setSettings(next);
      if (!next.demoMode && selectedCommunity?.isDemo) {
        const real = communities.find((item) => !item.isDemo);
        if (real) {
          setSelectedCommunityId(real.id);
          setPosts([]);
          setSelectedPostId(null);
          setWorkspaceMode('composer');
          setView('workspace');
          void loadPostsFor(real.id);
          notify('info', `Демо-режим выключен. Открыт паблик «${real.name}».`);
        }
      }
    },
    [communities, loadPostsFor, notify, selectedCommunity],
  );

  const handleDemoStarted = useCallback(
    (next: PublicSettings, community: Community) => {
      finishSetup();
      setSettings(next);
      setDemoCommunity(community);
      setCommunities((prev) =>
        prev.some((item) => item.id === community.id)
          ? prev.map((item) => (item.id === community.id ? community : item))
          : [...prev, community],
      );
      setSelectedCommunityId(community.id);
      setSelectedPostId(null);
      setWorkspaceMode('composer');
      setView('workspace');
      void loadPostsFor(community.id);
    },
    [loadPostsFor],
  );

  /* ---------------------------- workflow ------------------------------ */

  const refreshWorkflows = useCallback(async () => {
    try {
      const result = await api.listWorkflows();
      setWorkflows(result.workflows);
    } catch (err) {
      notify('error', errorMessage(err));
    }
  }, [notify]);

  async function handleWorkflowSaved(workflow: Workflow, created: boolean) {
    await refreshWorkflows();
    setWorkflowModal(null);
    notify('success', created ? `Workflow «${workflow.name}» добавлен в библиотеку` : 'Привязка промптов обновлена');
  }

  async function handleSetDefaultWorkflow(workflow: Workflow) {
    try {
      const result = await api.setDefaultWorkflow(workflow.id);
      setWorkflows(result.workflows);
      notify('success', `«${workflow.name}» теперь основной workflow`);
    } catch (err) {
      notify('error', errorMessage(err));
    }
  }

  async function handleDeleteWorkflow(workflow: Workflow) {
    const ok = await askConfirm({
      title: `Удалить workflow «${workflow.name}»?`,
      message: [
        workflow.managed
          ? 'Загруженная в панель копия файла будет удалена.'
          : 'Сам файл на диске останется — удалится только запись из библиотеки.',
        workflow.isDefault ? 'После удаления основным станет другой workflow из библиотеки.' : '',
        'В постах, которые ссылаются на этот workflow, нужно будет выбрать другой.',
      ]
        .filter(Boolean)
        .join(' '),
      confirmLabel: 'Удалить workflow',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.deleteWorkflow(workflow.id);
      await refreshWorkflows();
      // Сервер обнуляет закрепления удалённого workflow (FK ON DELETE SET NULL) — перечитываем паблики.
      try {
        const result = await api.listCommunities();
        setCommunities(result.communities);
        const freshDemo = result.communities.find((item) => item.isDemo) ?? null;
        if (freshDemo) setDemoCommunity(freshDemo);
      } catch {
        // Список пабликов обновится при следующей загрузке — не блокируем удаление.
      }
      setPosts((prev) =>
        prev.map((post) =>
          post.workflowId === workflow.id ? { ...post, workflowId: null, workflowName: null } : post,
        ),
      );
      notify('success', `Workflow «${workflow.name}» удалён`);
    } catch (err) {
      notify('error', errorMessage(err));
    }
  }

  /* ----------------------------- рендер ------------------------------- */

  if (loading) {
    return (
      <div className="boot-screen">
        <div className="boot-screen__glow" aria-hidden="true" />
        <BrandMark size={26} />
        <div className="boot-screen__title">GenPanel</div>
        <div className="boot-screen__text">
          <Spinner size={15} /> Загружаем панель…
        </div>
      </div>
    );
  }

  if (loadError || !settings) {
    return (
      <div className="boot-screen">
        <div className="boot-screen__glow" aria-hidden="true" />
        <BrandMark size={26} />
        <div className="boot-screen__title">Не удалось открыть панель</div>
        <p className="boot-screen__error">
          <AlertTriangle size={17} /> {loadError || 'Сервер не вернул настройки.'}
        </p>
        <button type="button" className="btn btn--primary" onClick={() => void loadBootstrap()}>
          <RefreshCw size={16} /> Попробовать снова
        </button>
      </div>
    );
  }

  const demoBlocked = Boolean(selectedCommunity?.isDemo && !settings.demoMode);

  return (
    <div className="app">
      <Sidebar
        communities={communities}
        selectedId={selectedCommunityId}
        view={view}
        workflowCount={workflows.length}
        demoMode={settings.demoMode}
        onSelectCommunity={handleSelectCommunity}
        onAddCommunity={() => setAddCommunityOpen(true)}
        onDeleteCommunity={(community) => void handleDeleteCommunity(community)}
        onChangeToken={setTokenCommunity}
        onOpenWorkflows={() => setView('workflows')}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="main">
        <div className="main__bg" aria-hidden="true" />
        <div className="main__inner">
          {view === 'workflows' ? (
            <WorkflowsPage
              workflows={workflows}
              onAdd={() => setWorkflowModal({ mode: 'add' })}
              onEdit={(workflow) => setWorkflowModal({ mode: 'edit', workflow })}
              onSetDefault={(workflow) => void handleSetDefaultWorkflow(workflow)}
              onDelete={(workflow) => void handleDeleteWorkflow(workflow)}
            />
          ) : !selectedCommunity ? (
            <Onboarding
              onSetup={() => setSetupStep(0)}
              demoMode={settings.demoMode}
              demoCommunityExists={Boolean(demoCommunity)}
              demoLoading={demoStarting}
              onAddCommunity={() => setAddCommunityOpen(true)}
              onStartDemo={() => void startDemo()}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          ) : (
            <div className="workspace">
              <div className="community-bar">
                <div className="community-bar__identity">
                  <Avatar community={selectedCommunity} size="lg" />
                  <div className="community-bar__text">
                    <div className="community-bar__name-row">
                      <span className="community-bar__name">{selectedCommunity.name}</span>
                      {selectedCommunity.isDemo ? <Badge tone="violet">демо-паблик</Badge> : null}
                      {settings.demoMode && !selectedCommunity.isDemo ? (
                        <Badge tone="violet">демо-режим</Badge>
                      ) : null}
                    </div>
                    <div className="community-bar__meta">
                      {selectedCommunity.screenName && `@${selectedCommunity.screenName} · `}
                      {selectedCommunity.vkGroupId > 0 && `ID ${selectedCommunity.vkGroupId}`}
                      {selectedCommunity.isDemo ? ' · публикация имитируется' : !selectedCommunity.tokenHint &&
                        `${selectedCommunity.vkGroupId > 0 ? ' · ' : ''}Ручная публикация`}
                    </div>
                  </div>
                </div>
                <div className="community-bar__actions">
                  <button
                    type="button"
                    className={cx('btn btn--ghost btn--sm', workspaceMode === 'history' && 'is-active')}
                    onClick={handleOpenHistory}
                    disabled={demoBlocked}
                  >
                    <HistoryIcon size={16} /> История
                    {posts.length > 0 ? <span className="count-pill">{posts.length}</span> : null}
                  </button>
                  {workspaceMode !== 'composer' ? (
                    <button type="button" className="btn btn--primary btn--sm" onClick={handleOpenComposer}>
                      <Plus size={16} /> Новый пост
                    </button>
                  ) : null}
                </div>
              </div>

              {demoBlocked ? (
                <div className="panel blocked-state">
                  <div className="blocked-state__icon">
                    <Sparkles size={26} />
                  </div>
                  <h2>Демо-паблик работает только в демо-режиме</h2>
                  <p>
                    Сейчас демо-режим выключен, поэтому генерация и публикация для этого паблика недоступны.
                    Включите демо-режим, чтобы продолжить, или выберите реальный паблик в списке слева.
                  </p>
                  <div className="blocked-state__actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => void startDemo()}
                      disabled={demoStarting}
                    >
                      {demoStarting ? <Spinner size={16} /> : <Sparkles size={16} />} Включить демо-режим
                    </button>
                    <button type="button" className="btn btn--secondary" onClick={() => setSettingsOpen(true)}>
                      <Settings2 size={16} /> Настройки
                    </button>
                  </div>
                </div>
              ) : workspaceMode === 'composer' ? (
                <Composer
                  key={selectedCommunity.id}
                  community={selectedCommunity}
                  onSavePrompt={handleSavePrompt}
                  settings={settings}
                  workflows={workflows}
                  onGenerate={handleGenerate}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onStartDemo={async () => {
                    await startDemo();
                  }}
                  onOpenWorkflows={() => setView('workflows')}
                  onPinWorkflow={handlePinWorkflow}
                />
              ) : workspaceMode === 'editor' && selectedPost ? (
                <Editor
                  key={selectedPost.id}
                  post={selectedPost}
                  community={selectedCommunity}
                  settings={settings}
                  workflows={workflows}
                  onPostUpdate={onPostUpdate}
                  onPostDeleted={onPostDeleted}
                  onBackToComposer={handleOpenComposer}
                  onOpenHistory={handleOpenHistory}
                  onOpenWorkflows={() => setView('workflows')}
                  notify={notify}
                  confirm={askConfirm}
                />
              ) : workspaceMode === 'editor' ? (
                <div className="panel empty-state">
                  <h2>Пост не найден</h2>
                  <p>Возможно, он был удалён. Откройте историю или создайте новый пост.</p>
                  <div className="blocked-state__actions">
                    <button type="button" className="btn btn--primary" onClick={handleOpenComposer}>
                      <Plus size={16} /> Новый пост
                    </button>
                    <button type="button" className="btn btn--secondary" onClick={handleOpenHistory}>
                      <HistoryIcon size={16} /> История
                    </button>
                  </div>
                </div>
              ) : (
                <History
                  posts={posts}
                  community={selectedCommunity}
                  loading={postsLoading}
                  demoMode={settings.demoMode}
                  onOpenPost={(postId) => void handleOpenPost(postId)}
                  onNewPost={handleOpenComposer}
                />
              )}
            </div>
          )}
        </div>
      </main>

      {setupStep !== null && !settingsOpen && !workflowModal && !addCommunityOpen && (
        <SetupWizard step={setupStep} changeStep={setSetupStep} settings={settings} workflows={workflows}
          close={finishSetup} configure={() => setSettingsOpen(true)} upload={() => setWorkflowModal({ mode: 'add' })}
          add={vk => { setStartWithVk(vk); setAddCommunityOpen(true); }}
          demo={() => void startDemo()} busy={demoStarting} />
      )}
      {addCommunityOpen ? (
        <CommunityAccessModal communities={communities} startWithVk={startWithVk}
          onClose={() => { setAddCommunityOpen(false); setStartWithVk(false); }} onSaved={handleCommunityAdded} />
      ) : null}
      {tokenCommunity ? (
        <CommunityAccessModal
          existing={tokenCommunity}
          communities={communities}
          onClose={() => setTokenCommunity(null)}
          onSaved={(community) => {
            setCommunities((prev) => prev.map((item) => item.id === community.id ? community : item));
            setTokenCommunity(null);
            notify('success', `Ключ VK для паблика «${community.name}» обновлён`);
          }}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsModal
          communities={communities}
          onCommunitiesChange={setCommunities}
          settings={settings}
          demoCommunity={demoCommunity}
          onClose={() => setSettingsOpen(false)}
          onSettingsChanged={handleSettingsChanged}
          onDemoStarted={handleDemoStarted}
          notify={notify}
        />
      ) : null}

      {workflowModal ? (
        <WorkflowModal
          mode={workflowModal.mode}
          workflow={workflowModal.mode === 'edit' ? workflowModal.workflow : undefined}
          onClose={() => setWorkflowModal(null)}
          onSaved={(workflow, created) => void handleWorkflowSaved(workflow, created)}
        />
      ) : null}

      {confirmState ? (
        <ConfirmDialog
          {...confirmState.options}
          onCancel={() => resolveConfirm(false)}
          onConfirm={() => resolveConfirm(true)}
        />
      ) : null}

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
