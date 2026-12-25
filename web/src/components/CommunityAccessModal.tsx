import { useState, type FormEvent } from 'react';
import { ChevronDown, Eye, EyeOff, KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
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
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function save(useVkId = false) {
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
    if (withToken && !useVkId && !token.trim()) {
      setError('Вставьте пользовательский токен VK.');
      return;
    }
    setLoading(true);
    try {
      const key = useVkId ? await loginVkId() : token.trim();
      const { community } = existing
        ? await api.updateCommunityToken(existing.id, key, needsQuery ? query.trim() : undefined)
        : await api.createCommunity({ query: query.trim(), token: withToken ? key : undefined, name: withToken ? undefined : name.trim() });
      onSaved(community);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      title={existing ? (existing.tokenHint ? 'Изменить ключ VK' : 'Подключить VK') : 'Добавить паблик'}
      subtitle={existing ? existing.name : 'Для ручной публикации ключ VK не нужен. Его можно подключить позже.'}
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
            {loading ? (withToken ? 'Проверяем…' : 'Создаём…') : !withToken ? 'Создать паблик' : existing ? 'Проверить и сохранить' : 'Проверить и добавить'}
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
            Текущий ключ: {existing.tokenHint}. Заменим его только после проверки нового ключа через VK API.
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
          <>
            <div className="field">
              <button type="button" className="btn btn--primary" disabled={loading} onClick={() => void save(true)}>
                Войти через VK ID и подключить паблик
              </button>
              <span className="field__hint">После входа панель проверит доступ к паблику и сохранит ключ. Можно также ввести токен вручную.</span>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="community-token">
                {existing ? 'Новый пользовательский токен VK' : 'Пользовательский токен VK'}
              </label>
              <div className="input-with-action">
                <KeyRound size={16} className="input-with-action__icon" />
                <input
                  id="community-token"
                  autoFocus={!needsQuery}
                  maxLength={2000}
                  className="input input--with-icon input--with-button"
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="vk1.a.…"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={loading}
                />
                <button
                  type="button"
                  className="input-with-action__btn"
                  onClick={() => setShowToken((value) => !value)}
                  aria-label={showToken ? 'Скрыть ключ' : 'Показать ключ'}
                  title={showToken ? 'Скрыть ключ' : 'Показать ключ'}
                >
                  {showToken ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              <span className="field__hint">
                Нужен токен редактора или администратора с правами wall и photos. Ключ из настроек сообщества для публикации с фото не подходит.
              </span>
            </div>

            <div className="help-accordion">
              <button
                type="button"
                className="help-accordion__toggle"
                onClick={() => setHelpOpen((value) => !value)}
                aria-expanded={helpOpen}
              >
                <span>Какой токен нужен для публикации?</span>
                <ChevronDown size={17} className={helpOpen ? 'rotate-180' : undefined} />
              </button>
              {helpOpen ? (
                <ol className="help-accordion__list">
                  <li>Войдите в VK под учётной записью редактора или администратора этого паблика.</li>
                  <li>Получите пользовательский токен через OAuth приложения VK с доступом к стене и фотографиям.</li>
                  <li>Вставьте только токен. Панель проверит доступ к загрузке фото без публикации и сохранит токен в зашифрованном виде.</li>
                </ol>
              ) : null}
            </div>
          </>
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
