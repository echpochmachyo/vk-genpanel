import { useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { api, errorMessage } from '../api';
import { loginVkId } from '../vkId';
import type { Community } from '../types';
import { Modal } from './Modal';
import { Callout, Spinner, Toggle } from './ui';

interface CommunityAccessModalProps {
  existing?: Community;
  onClose: () => void;
  onSaved: (community: Community) => void;
}

export function CommunityAccessModal({ existing, onClose, onSaved }: CommunityAccessModalProps) {
  const [query, setQuery] = useState(existing?.screenName ?? '');
  const [name, setName] = useState('');
  const [withToken, setWithToken] = useState(Boolean(existing));
  const needsQuery = !existing || existing.vkGroupId <= 0;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function save() {
    if (loading) return;
    setError(null);
    if (!withToken && !name.trim() && !query.trim()) {
      setError('Укажите название или адрес паблика.');
      return;
    }
    if (withToken && needsQuery && !query.trim()) {
      setError('Укажите ID, короткое имя или ссылку на сообщество.');
      return;
    }
    setLoading(true);
    try {
      const { community } = existing
        ? await api.updateCommunityToken(existing.id, await loginVkId(), needsQuery ? query.trim() : undefined)
        : await api.createCommunity(withToken
          ? { query: query.trim(), token: await loginVkId() }
          : { query: query.trim(), name: name.trim() });
      onSaved(community);
    } catch (err) {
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
          <button type="submit" form="add-community-form" className="btn btn--primary" disabled={loading}>
            {loading ? <Spinner size={16} /> : <ShieldCheck size={16} />}
            {loading ? (withToken ? 'Проверяем…' : 'Создаём…') : !withToken ? 'Создать паблик' : 'Войти через VK ID'}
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
        {needsQuery && (
          <div className="field">
            <label className="field__label" htmlFor="community-query">
              Адрес или ID сообщества{!withToken && ' (необязательно)'}
            </label>
            <input
              id="community-query"
              className="input"
              type="text"
              autoFocus={withToken}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="vk.com/my_community, club123456 или 123456"
              autoComplete="off"
              disabled={loading}
            />
            <span className="field__hint">{withToken ? 'Подойдёт ссылка, короткое имя или числовой ID.' : 'Для кнопки «Открыть паблик» в ручном превью.'}</span>
          </div>
        )}

        {withToken && (
          <p className="field__hint">
            Войдите через VK ID как редактор или администратор паблика. Панель проверит доступ
            к загрузке фотографий и сохранит подключение без тестовой публикации.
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
