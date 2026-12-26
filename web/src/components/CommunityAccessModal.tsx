import { useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api';
import { loginVkId } from '../vkId';
import type { Community } from '../types';
import { Modal } from './Modal';
import { Callout, Spinner, Toggle } from './ui';

interface CommunityAccessModalProps {
  existing?: Community;
  communities: Community[];
  startWithVk?: boolean;
  onClose: () => void;
  onSaved: (community: Community) => void;
}

export function CommunityAccessModal({ existing, communities, startWithVk, onClose, onSaved }: CommunityAccessModalProps) {
  const [query, setQuery] = useState(existing?.screenName ?? '');
  const [name, setName] = useState('');
  const [withToken, setWithToken] = useState(Boolean(existing || startWithVk));
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.managedGroups>> | null>(null);
  const [selected, setSelected] = useState(0);
  const [search, setSearch] = useState('');
  const fixedId = existing && existing.vkGroupId > 0 ? existing.vkGroupId : 0;
  const taken = new Set(communities.filter(c => c.id !== existing?.id).map(c => c.vkGroupId));
  const groups = result?.groups.filter(g => !fixedId || g.id === fixedId) ?? [];
  const visible = groups.filter(g => [g.name, g.screenName, String(g.id)].some(s => s.toLowerCase().includes(search.trim().toLowerCase())));
  const choosing = withToken && Boolean(result?.selection && groups.length);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function save() {
    if (loading) return;
    setError(null);
    if (!withToken && !name.trim() && !query.trim()) {
      setError('Укажите название или адрес паблика.');
      return;
    }
    setLoading(true);
    try {
      if (!withToken) {
        onSaved((await api.createCommunity({ query: query.trim(), name: name.trim() })).community);
        return;
      }
      if (!choosing || !result?.selection) {
        const next = await api.managedGroups(await loginVkId());
        setResult(next);
        setSearch('');
        setSelected(next.groups.some(g => g.id === fixedId) ? fixedId : 0);
        return;
      }
      if (!selected || taken.has(selected)) return;
      const token = { selection: result.selection };
      const { community } = existing
        ? await api.updateCommunityToken(existing.id, token, String(selected))
        : await api.createCommunity({ query: String(selected), token });
      onSaved(community);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VK_SESSION') setResult(null);
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      title={existing ? (existing.tokenHint ? 'Обновить подключение VK ID' : 'Подключить VK ID') : 'Добавить паблик'}
      subtitle={existing ? existing.name : 'Для ручной публикации вход через VK ID не нужен. Подключить паблик можно позже.'}
      icon={existing ? <KeyRound size={20} /> : <UserPlus size={20} />}
      onClose={loading ? () => undefined : onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={loading}>
            Отмена
          </button>
          <button type="submit" form="add-community-form" className="btn btn--primary" disabled={loading || (choosing && !selected)}>
            {loading ? <Spinner size={16} /> : <ShieldCheck size={16} />}
            {loading ? (withToken && !choosing ? 'Получаем паблики…' : 'Сохраняем…')
              : !withToken ? 'Создать паблик' : choosing ? (existing ? 'Подключить' : 'Добавить паблик') : 'Войти через VK ID'}
          </button>
        </>
      }
    >
      <form id="add-community-form" className="form-stack" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
        {!existing && (
          <div className="field__label-row">
            <span className="field__label">Автопубликация через VK API</span>
            <Toggle checked={withToken} disabled={loading} label="Автопубликация через VK API"
              onChange={(value) => { setWithToken(value); setError(null); }} />
          </div>
        )}
        {!withToken && (
          <div className="field">
            <label className="field__label" htmlFor="community-name">Название паблика</label>
            <input id="community-name" className="input" autoFocus value={name} maxLength={150}
              onChange={(event) => setName(event.target.value)} placeholder="Мой паблик" disabled={loading} />
          </div>
        )}
        {existing?.tokenHint && (
          <div className="field__hint">
            Паблик уже подключён. Текущий доступ сохранится до успешной проверки нового входа.
          </div>
        )}
        {!withToken && (
          <div className="field">
            <label className="field__label" htmlFor="community-query">
              Адрес или ID сообщества (необязательно)
            </label>
            <input
              id="community-query"
              className="input"
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="vk.com/my_community, club123456 или 123456"
              autoComplete="off"
              disabled={loading}
            />
            <span className="field__hint">Для кнопки «Открыть паблик» в ручном превью.</span>
          </div>
        )}

        {withToken && result && (choosing ? (
          <div className="field">
            <span className="field__label">{fixedId ? 'Подтвердите подключение' : 'Выберите паблик'}</span>
            {groups.length > 4 && <input className="input" type="search" aria-label="Поиск паблика"
              placeholder="Название, адрес или ID" disabled={loading} value={search}
              onChange={event => { setSearch(event.target.value); setSelected(0); }} />}
            <div className="vk-choices">
              {visible.map(group => (
                <label key={group.id} className="vk-choice">
                  <input type="radio" name="vk-group" disabled={loading || taken.has(group.id)}
                    checked={selected === group.id} onChange={() => { setSelected(group.id); setError(null); }} />
                  <span><strong>{group.name}</strong>
                    <span className="field__hint">{group.screenName ? '@' + group.screenName : 'ID ' + group.id}
                      {taken.has(group.id) ? ' · Уже добавлен' : group.level === 3 ? ' · Администратор' : group.level === 2 ? ' · Редактор' : ''}
                    </span>
                  </span>
                </label>
              ))}
              {!visible.length && <span className="field__hint">По этому запросу пабликов нет.</span>}
            </div>
            <button type="button" className="link-btn" disabled={loading}
              onClick={() => { setResult(null); setSelected(0); setError(null); }}>Сменить аккаунт VK ID</button>
          </div>
        ) : <Callout tone="info">{fixedId ? 'Этот аккаунт не управляет выбранным пабликом. Войдите под другим аккаунтом.'
          : 'VK не вернул пабликов с ролью редактора или администратора. Проверьте аккаунт и доступ к сообществам.'}</Callout>)}
        {withToken && !result && (
          <p className="field__hint">
            После входа появятся паблики, где вы редактор или администратор. При подключении панель проверит доступ к загрузке фото без публикации.
          </p>
        )}
        {error ? (
          <Callout tone="error">
            <span>{error}</span>
          </Callout>
        ) : null}
      </form>
    </Modal>
  );
}
