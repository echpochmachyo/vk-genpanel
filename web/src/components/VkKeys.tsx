import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, errorMessage } from '../api';
import type { Community } from '../types';
import { loginVkId } from '../vkId';
import { Callout, Spinner } from './ui';

function remaining(expires: number | null, now: number) {
  if (!expires) return 'Срок неизвестен';
  const minutes = Math.ceil((expires - now) / 60000);
  if (minutes <= 0) return 'Срок истёк';
  if (minutes < 60) return 'Осталось ' + minutes + ' мин';
  return 'Осталось ' + Math.floor(minutes / 60) + ' ч ' + minutes % 60 + ' мин';
}

export function VkKeys({ communities, onChange, busy, saving, setBusy }: {
  communities: Community[]; onChange: (items: Community[]) => void;
  busy: boolean; saving: boolean; setBusy: (busy: boolean) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [results, setResults] = useState<Awaited<ReturnType<typeof api.renewVk>>['results']>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const linked = communities.filter(c => !c.isDemo && c.vkGroupId > 0 && c.tokenHint);
  if (!linked.length) return null;
  const login = linked.some(c => !c.vkCanRefresh);
  async function renew() {
    setBusy(true);
    setError('');
    setResults([]);
    try {
      const response = await api.renewVk(login ? await loginVkId() : undefined);
      onChange(response.communities);
      setResults(response.results);
      setNow(Date.now());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h3 className="settings-row__title">Ключи VK ID</h3>
      <div className="vk-choices">
        {linked.map(c => {
          const result = results.find(item => item.id === c.id);
          return <div key={c.id} className="vk-key">
            <strong>{c.name}</strong>
            <span className="field__hint">
              {remaining(c.vkExpiresAt, now)}
              {c.vkExpiresAt && c.vkExpiresAt > now ? ' · до ' + new Date(c.vkExpiresAt).toLocaleString('ru-RU') : ''}
              {!c.vkCanRefresh && ' · нужен вход'}
            </span>
            {result && <span style={{ color: result.ok ? 'var(--green)' : 'var(--red)' }}>{result.message}</span>}
          </div>;
        })}
      </div>
      {login && <p className="field__hint">Для подключений без ключа обновления откроется VK ID. Вход обновит доступ только к пабликам, которыми управляет выбранный аккаунт.</p>}
      <button type="button" className="btn btn--secondary" disabled={busy || saving} onClick={() => void renew()}>
        {busy ? <Spinner size={16} /> : <RefreshCw size={16} />}
        {busy ? 'Обновляем…' : 'Обновить все ключи VK ID'}
      </button>
      {results.length > 0 && <span role="status">Обновлено {results.filter(r => r.ok).length} из {results.length}</span>}
      {error && <Callout tone="error">{error}</Callout>}
    </section>
  );
}
