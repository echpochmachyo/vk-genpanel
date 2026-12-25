import { useState } from 'react';
import { RotateCcw, ScrollText } from 'lucide-react';
import { errorMessage } from '../api';
import type { Community } from '../types';
import { Modal } from './Modal';
import { Callout } from './ui';

const MAX_SYSTEM_PROMPT_LENGTH = 8000;

interface Props {
  community: Community;
  defaultPrompt: string;
  onSave: (prompt: string | null) => Promise<void>;
  onClose: () => void;
}

export function CommunityPromptModal({ community, defaultPrompt, onSave, onClose }: Props) {
  const [systemPrompt, setSystemPrompt] = useState(community.systemPrompt ?? defaultPrompt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    try {
      const prompt = systemPrompt.trim();
      await onSave(!prompt || prompt === defaultPrompt ? null : prompt);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Системный промпт"
      subtitle={`Изменения применяются только к паблику «${community.name}».`}
      icon={<ScrollText size={20} />}
      size="lg"
      onClose={saving ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>Отмена</button>
          <button type="button" className="btn btn--primary" onClick={save} disabled={saving}>
            {saving ? 'Сохраняем…' : 'Сохранить для паблика'}
          </button>
        </>
      }
    >
      <div className="field">
        <div className="field__label-row">
          <label className="field__label" htmlFor="settings-system-prompt">
            Промпт для модели
          </label>
          <span className="field__value">
            {systemPrompt.length} / {MAX_SYSTEM_PROMPT_LENGTH}
          </span>
        </div>
        <textarea
          id="settings-system-prompt"
          className="textarea settings-prompt-textarea"
          value={systemPrompt}
          onChange={(event) => {
            setSystemPrompt(event.target.value);
            if (error) setError(null);
          }}
          rows={14}
          maxLength={MAX_SYSTEM_PROMPT_LENGTH}
          spellCheck={false}
          disabled={saving}
        />
        <div className="settings-prompt-actions">
          <span className="field__hint">
            Пустое поле вернёт встроенный промпт. Для отдельного поста его можно обойти переключателем в
            форме создания поста.
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setSystemPrompt(defaultPrompt)}
            disabled={saving || systemPrompt === defaultPrompt}
          >
            <RotateCcw size={14} /> Сбросить к встроенному
          </button>
        </div>
      </div>
      {error ? <Callout tone="error">{error}</Callout> : null}
    </Modal>
  );
}
