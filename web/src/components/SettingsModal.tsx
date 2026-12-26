import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,

  KeyRound,
  Palette,
  RefreshCw,
  Save,
  Server,
  Settings2,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import { chooseTheme } from '../theme';
import type { Community, ComfyTestResponse, ModelInfo, PublicSettings } from '../types';
import { Modal } from './Modal';
import { VkKeys } from './VkKeys';
import { Callout, Spinner, Toggle } from './ui';
import type { ToastType } from './Toasts';

interface SettingsModalProps {
  communities: Community[];
  onCommunitiesChange: (items: Community[]) => void;
  settings: PublicSettings;
  demoCommunity: Community | null;
  onClose: () => void;
  onSettingsChanged: (settings: PublicSettings) => void;
  onDemoStarted: (settings: PublicSettings, community: Community) => void;
  notify: (type: ToastType, message: string) => void;
}

interface KeyTestState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  message?: string;
}

export function SettingsModal({
  communities,
  onCommunitiesChange,
  settings,
  demoCommunity,
  onClose,
  onSettingsChanged,
  onDemoStarted,
  notify,
}: SettingsModalProps) {
  const [baseUrl, setBaseUrl] = useState(settings.openaiBaseUrl);
  const [renewing, setRenewing] = useState(false);
  const urlChanged = baseUrl.trim().replace(/\/+$/, '') !== settings.openaiBaseUrl;
  const [model, setModel] = useState(settings.textModel);
  const [temperature, setTemperature] = useState(settings.temperature);
  const [demoMode, setDemoMode] = useState(settings.demoMode);
  const [comfyUrl, setComfyUrl] = useState(settings.comfyUrl);
  const [timeoutSec, setTimeoutSec] = useState(String(settings.comfyTimeoutSec));

  const [newKey, setNewKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [keyTest, setKeyTest] = useState<KeyTestState>({ status: 'idle' });

  const [comfyTest, setComfyTest] = useState<ComfyTestResponse | null>(null);
  const [comfyTestError, setComfyTestError] = useState<string | null>(null);
  const [comfyTesting, setComfyTesting] = useState(false);

  const [models, setModels] = useState<ModelInfo[]>([]);


  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);


  async function handleKeyTest() {
    setKeyTest({ status: 'loading' });
    const typedKey = newKey.trim();
    if (!typedKey && (removeKey || urlChanged || !settings.openaiKeySet)) {
      setKeyTest({ status: 'error', message: 'Введите API-ключ для этого адреса.' });
      return;
    }
    try {
      const result = await api.testOpenAI({ baseUrl: baseUrl.trim(), apiKey: typedKey || undefined });
      setModels(result.models);
      setKeyTest({ status: 'ok', message: result.message });
    } catch (err) {
      setKeyTest({ status: 'error', message: errorMessage(err) });
    }
  }

  async function handleComfyTest() {
    setComfyTesting(true);
    setComfyTest(null);
    setComfyTestError(null);
    try {
      const result = await api.testComfy({
        comfyUrl: comfyUrl.trim(),
        timeoutSec: Number(timeoutSec) || undefined,
      });
      setComfyTest(result);
    } catch (err) {
      setComfyTestError(errorMessage(err));
    } finally {
      setComfyTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || renewing) return;
    setError(null);

    if ((newKey.trim() || baseUrl.trim()) && !model.trim() && !demoMode) {
      setError('Укажите модель для текста.');
      return;
    }
    if (!/^https?:\/\/[^\s]+$/i.test(comfyUrl.trim())) {
      setError('Адрес ComfyUI должен быть полным URL, например http://127.0.0.1:8188.');
      return;
    }
    const timeout = Math.round(Number(timeoutSec));
    if (!Number.isFinite(timeout) || timeout < 30 || timeout > 3600) {
      setError('Таймаут генерации должен быть числом от 30 до 3600 секунд.');
      return;
    }

    setSaving(true);
    try {
      const payload: Parameters<typeof api.updateSettings>[0] = {
        openaiBaseUrl: baseUrl.trim() || undefined,
        textModel: model.trim() || undefined,
        temperature,
        demoMode,
        comfyUrl: comfyUrl.trim(),
        comfyTimeoutSec: timeout,
      };
      if (newKey.trim()) payload.openaiApiKey = newKey.trim();
      if (removeKey) payload.clearOpenaiKey = true;

      const { settings: updated } = await api.updateSettings(payload);

      if (demoMode && !demoCommunity) {
        const demo = await api.startDemo();
        onDemoStarted(demo.settings, demo.community);
        notify('success', 'Настройки сохранены. Демо-режим включён, добавлен демо-паблик.');
      } else {
        onSettingsChanged(updated);
        notify('success', 'Настройки сохранены.');
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const hasStoredKey = settings.openaiKeySet && !removeKey && !urlChanged;

  return (
    <Modal
      title="Настройки"
      subtitle="Подключите API и ComfyUI или включите демо-режим, чтобы освоиться без настройки."
      icon={<Settings2 size={20} />}
      onClose={saving || renewing ? () => undefined : onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving || renewing}>
            Отмена
          </button>
          <button type="submit" form="settings-form" className="btn btn--primary" disabled={saving || renewing}>
            {saving ? <Spinner size={16} /> : <Save size={16} />}
            {saving ? 'Сохраняем…' : 'Сохранить изменения'}
          </button>
        </>
      }
    >
      <form id="settings-form" className="settings-form" onSubmit={handleSubmit}>
        <section className="settings-card">
          <div className="settings-row">
            <div className="settings-row__icon settings-row__icon--violet"><Palette size={19} /></div>
            <div className="settings-row__text">
              <label className="settings-row__title" htmlFor="theme">Тема оформления</label>
              <p>Применяется сразу и сохраняется в этом браузере.</p>
            </div>
            <select id="theme" className="select theme-select" defaultValue={document.documentElement.dataset.theme}
              onChange={event => {
                if (!chooseTheme(event.target.value === 'graphite' ? 'graphite' : 'classic')) {
                  notify('info', 'Браузер запретил сохранение. Тема действует до перезагрузки.');
                }
              }}>
              <option value="classic">Классическая</option>
              <option value="graphite">Графит</option>
            </select>
          </div>
        </section>
        <VkKeys communities={communities} onChange={onCommunitiesChange} busy={renewing} saving={saving} setBusy={setRenewing} />
        {/* Демо-режим */}
        <section className="settings-card settings-card--demo">
          <div className="settings-row">
            <div className="settings-row__icon settings-row__icon--violet">
              <Sparkles size={19} />
            </div>
            <div className="settings-row__text">
              <div className="settings-row__title">
                Демо-режим
                <span className="mini-tag mini-tag--violet">без ключей и ComfyUI</span>
              </div>
              <p>
                Текст поста генерируется по шаблону, изображение рисуется абстрактной композицией, а публикация
                имитируется. Удобно, чтобы пройти весь сценарий и потренироваться.
              </p>
            </div>
            <Toggle checked={demoMode} onChange={setDemoMode} label="Демо-режим" />
          </div>
        </section>

        {/* API */}
        <section className="settings-card">
          <div className="settings-card__head">
            <span className="settings-card__icon">
              <KeyRound size={17} />
            </span>
            <div>
              <h3>OpenAI-совместимый API</h3>
              <p>Модель пишет текст поста и английский промпт для иллюстрации.</p>
            </div>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="settings-api-url">Базовый URL API</label>
            <input id="settings-api-url" className="input" type="url" value={baseUrl}
              placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false}
              required={Boolean(settings.openaiBaseUrl || newKey.trim())} maxLength={500}
              disabled={saving || keyTest.status === 'loading'}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setKeyTest({ status: 'idle' });
                setModels([]);
              }} />
            <span className="field__hint">Укажите адрес до /chat/completions, включая /v1, если он нужен.</span>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="settings-openai-key">
              API-ключ
            </label>
            <div className="input-with-action">
              <KeyRound size={16} className="input-with-action__icon" />
              <input
                id="settings-openai-key"
                className="input input--with-icon input--with-button"
                type={showKey ? 'text' : 'password'}
                value={newKey}
                onChange={(event) => {
                  setModels([]);
                  setNewKey(event.target.value);
                  if (event.target.value) setRemoveKey(false);
                  if (keyTest.status !== 'idle') setKeyTest({ status: 'idle' });
                }}
                placeholder={hasStoredKey ? 'Вставьте новый ключ, чтобы заменить сохранённый' : 'API-ключ'}
                autoComplete="off"
                spellCheck={false}
                disabled={saving || keyTest.status === 'loading'}
              />
              <button
                type="button"
                className="input-with-action__btn"
                onClick={() => setShowKey((value) => !value)}
                aria-label={showKey ? 'Скрыть ключ' : 'Показать ключ'}
              >
                {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            <div className="field__hint field__hint--row">
              <span>
                {newKey.trim()
                  ? 'Новый ключ сохранится после нажатия «Сохранить изменения».'
                  : removeKey
                    ? 'Ключ будет удалён после сохранения.'
                    : urlChanged && settings.openaiKeySet
                      ? 'Для нового адреса введите ключ заново или удалите сохранённый ключ.'
                      : hasStoredKey ? `Ключ сохранён: ${settings.openaiKeyHint ?? '••••'}` : 'Введите ключ провайдера.'}
              </span>
              {settings.openaiKeySet && !newKey.trim() ? (
                removeKey ? (
                  <button type="button" className="link-btn" onClick={() => setRemoveKey(false)}>
                    Оставить ключ
                  </button>
                ) : (
                  <button type="button" className="link-btn link-btn--danger" onClick={() => setRemoveKey(true)}>
                    <Trash2 size={13} /> Удалить ключ
                  </button>
                )
              ) : null}
            </div>
          </div>

          <div className="settings-actions-row">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleKeyTest}
              disabled={keyTest.status === 'loading' || saving}
            >
              {keyTest.status === 'loading' ? <Spinner size={15} /> : <KeyRound size={15} />}
              Проверить подключение
            </button>
            <span className="settings-actions-row__hint">
              Проверим доступ к /models и загрузим каталог без генерации текста.
            </span>
          </div>
          {keyTest.status === 'ok' ? (
            <Callout tone="success" icon={<CheckCircle2 size={17} />}>
              {keyTest.message}
            </Callout>
          ) : null}
          {keyTest.status === 'error' ? (
            <Callout tone="error" icon={<XCircle size={17} />}>
              {keyTest.message}
            </Callout>
          ) : null}

          <div className="field">
            <label className="field__label" htmlFor="settings-model">
              Модель для текста
            </label>
            <div className="model-input-row">
              <input
                id="settings-model"
                className="input"
                type="text"
                list="openai-models"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="ID модели"
                spellCheck={false}
                autoComplete="off"
                disabled={saving}
              />
              <button
                type="button"
                className="btn btn--secondary btn--icon-square"
                onClick={handleKeyTest}
                disabled={keyTest.status === 'loading' || saving}
                title="Обновить каталог моделей"
                aria-label="Обновить каталог моделей"
              >
                <RefreshCw size={16} className={keyTest.status === 'loading' ? 'spin' : undefined} />
              </button>
            </div>
            <datalist id="openai-models">
              {models.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </datalist>
            <span className="field__hint">
              {models.length ? `Моделей: ${models.length}. ` : ''}ID модели можно ввести вручную, даже если /models недоступен.
            </span>
          </div>

          <div className="field">
            <div className="field__label-row">
              <label className="field__label" htmlFor="settings-temperature">
                Температура
              </label>
              <span className="field__value">{temperature.toFixed(2)}</span>
            </div>
            <input
              id="settings-temperature"
              className="range"
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={temperature}
              onChange={(event) => setTemperature(Number(event.target.value))}
              disabled={saving}
            />
            <div className="range-scale">
              <span>Точнее и предсказуемее</span>
              <span>Живее и креативнее</span>
            </div>
          </div>
        </section>

        {/* ComfyUI */}
        <section className="settings-card">
          <div className="settings-card__head">
            <span className="settings-card__icon">
              <Server size={17} />
            </span>
            <div>
              <h3>ComfyUI (HTTP API)</h3>
              <p>Панель отправляет ваш workflow в запущенный ComfyUI через HTTP API и забирает готовое изображение.</p>
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label className="field__label" htmlFor="settings-comfy-url">
                Адрес запущенного ComfyUI
              </label>
              <input
                id="settings-comfy-url"
                className="input"
                type="text"
                value={comfyUrl}
                onChange={(event) => setComfyUrl(event.target.value)}
                placeholder="http://127.0.0.1:8188"
                spellCheck={false}
                autoComplete="off"
                disabled={saving}
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="settings-comfy-timeout">
                Таймаут генерации, сек
              </label>
              <input
                id="settings-comfy-timeout"
                className="input"
                type="number"
                min={30}
                max={3600}
                step={10}
                value={timeoutSec}
                onChange={(event) => setTimeoutSec(event.target.value)}
                disabled={saving}
              />
            </div>
          </div>

          <div className="settings-actions-row">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleComfyTest}
              disabled={comfyTesting || saving}
            >
              {comfyTesting ? <Spinner size={15} /> : <Server size={15} />}
              Проверить подключение
            </button>
            <span className="settings-actions-row__hint">Проверим, что сервер ComfyUI отвечает по этому адресу</span>
          </div>

          {comfyTestError ? (
            <Callout tone="error" icon={<XCircle size={17} />}>
              {comfyTestError}
            </Callout>
          ) : null}
          {comfyTest ? (
            <div className={`comfy-test ${comfyTest.ok ? 'is-ok' : 'is-failed'}`}>
              <div className="comfy-test__row">
                {comfyTest.server.ok ? (
                  <CheckCircle2 size={17} className="text-success" />
                ) : (
                  <XCircle size={17} className="text-danger" />
                )}
                <div>
                  <strong>Сервер ComfyUI</strong>
                  <span>{comfyTest.server.message}</span>
                </div>
              </div>
            </div>
          ) : null}

          <details className="settings-help">
            <summary>Как запустить ComfyUI и подготовить workflow</summary>
            <ol>
              <li>
                Запустите ComfyUI удобным способом (например, <code>python main.py</code> в папке ComfyUI).
                По умолчанию он доступен по адресу <code>http://127.0.0.1:8188</code>.
              </li>
              <li>
                В ComfyUI соберите граф генерации с узлом сохранения изображения (например, SaveImage), затем
                экспортируйте его в API-формат: <code>File → Export (API)</code>.
              </li>
              <li>
                UI-формат (обычный экспорт) для HTTP API не подходит — панель попросит переэкспортировать граф.
              </li>
              <li>Добавьте файл в разделе «Workflow» — панель сама найдёт узлы промпта.</li>
            </ol>
          </details>
        </section>

        {error ? (
          <Callout tone="error" icon={<XCircle size={17} />}>
            {error}
          </Callout>
        ) : null}
      </form>
    </Modal>
  );
}
