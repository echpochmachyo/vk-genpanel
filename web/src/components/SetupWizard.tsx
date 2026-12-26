import { ArrowRight, Compass, Image, Layers, Type, Users } from 'lucide-react';
import type { PublicSettings, Workflow } from '../types';
import { Modal } from './Modal';

const steps = [
  { title: 'Как вы будете готовить текст?', icon: Type, action: 'Настроить модель',
    body: 'Для генерации по брифу подключите текстовую модель. Если тексты и промпты уже готовы, переходите дальше. В новом посте выберите «Ввести вручную».' },
  { title: 'Подготовьте иллюстрации', icon: Image, action: 'Настроить ComfyUI',
    body: 'Для генерации изображений укажите адрес ComfyUI и проверьте соединение в настройках. Вы можете загрузить свой workflow сейчас или вернуться к нему позже.' },
  { title: 'Добавьте первый паблик', icon: Users, action: 'Подключить через VK ID',
    body: 'После входа выберите сообщество, в котором вы редактор или администратор. Если хотите публиковать вручную, достаточно названия паблика.' },
];

export function SetupWizard({ step, changeStep, settings, workflows, close, configure, upload, add, demo, busy }: {
  step: number; changeStep: (step: number) => void; settings: PublicSettings; workflows: Workflow[];
  close: () => void; configure: () => void; upload: () => void; add: (vk: boolean) => void;
  demo: () => void; busy: boolean;
}) {
  const { title, body, icon: Icon, action } = steps[step];
  const workflow = workflows.find(w => w.isDefault) ?? workflows[0];
  return (
    <Modal title="Первоначальная настройка" subtitle={`Шаг ${step + 1} из 3`} icon={<Compass size={21} />}
      onClose={close} footer={<>
        <button className="btn btn--secondary" disabled={busy} onClick={() => step ? changeStep(step - 1) : close()}>
          {step ? 'Назад' : 'Пропустить'}
        </button>
        <button className="btn btn--primary" disabled={busy} onClick={() => step === 2 ? add(true) : changeStep(step + 1)}>
          {step === 2 ? action : 'Далее'} <ArrowRight size={16} />
        </button>
      </>}>
      <div className="form-stack">
        <div className="setup-progress" aria-hidden="true">
          {steps.map((s, i) => <span className={i <= step ? 'active' : ''} key={s.title} />)}
        </div>
        <div className="settings-row">
          <div className="settings-row__icon settings-row__icon--violet"><Icon size={20} /></div>
          <div className="settings-row__text">
            <h3 className="settings-row__title">{title}</h3>
            <p>{body}</p>
          </div>
        </div>
        {step < 2 && <div className="settings-card">
          <span className="field__hint">{step === 0
            ? settings.openaiKeySet ? 'Модель · ' + settings.textModel : 'Ключ модели пока не задан'
            : 'Адрес ComfyUI · ' + settings.comfyUrl}</span>
          <button className="btn btn--secondary" disabled={busy} onClick={configure}>{action}</button>
          {step === 1 && <>
            <span className="field__hint">{workflow ? 'Workflow · ' + workflow.name : 'Workflow пока не добавлен'}</span>
            <button className="btn btn--secondary" onClick={upload}><Layers size={16} />Добавить workflow</button>
          </>}
        </div>}
        {step === 0 && <button className="link-btn" disabled={busy} onClick={demo}>
          {busy ? 'Запускаем…' : 'Попробовать демо без настройки сервисов'}
        </button>}
        {step === 2 && <button className="btn btn--secondary" onClick={() => add(false)}>Создать без подключения VK</button>}
      </div>
    </Modal>
  );
}
