import {
  ArrowRight,
  Check,
  Heart,
  Image as ImageIcon,
  MessageCircle,
  Plus,
  Send,
  Share2,
  Sparkles,
} from 'lucide-react';
import { Spinner } from './ui';

interface OnboardingProps {
  onSetup: () => void;
  demoMode: boolean;
  demoCommunityExists: boolean;
  demoLoading: boolean;
  onAddCommunity: () => void;
  onStartDemo: () => void;
  onOpenSettings: () => void;
}

const STEPS = [
  { n: '01', title: 'Бриф', text: 'Тема, объём и системный промпт будущего поста' },
  { n: '02', title: 'Текст и промпт', text: 'Модель пишет пост и английский промпт' },
  { n: '03', title: 'Иллюстрация', text: 'ComfyUI по HTTP API рисует картинку по вашему workflow' },
  { n: '04', title: 'Публикация', text: 'Запись с фото выходит на стене сообщества' },
];

export function Onboarding({
  onSetup,
  demoMode,
  demoCommunityExists,
  demoLoading,
  onAddCommunity,
  onStartDemo,
  onOpenSettings,
}: OnboardingProps) {
  return (
    <div className="onboarding">
      <div className="onboarding__glow onboarding__glow--one" aria-hidden="true" />
      <div className="onboarding__glow onboarding__glow--two" aria-hidden="true" />

      <section className="hero">
        <div className="hero__content">
          <div className="eyebrow">
            <span className="eyebrow__dot" />
            Контент-студия для сообществ ВКонтакте
          </div>
          <h1 className="hero__title">
            Посты, которые
            <br />
            <span className="gradient-text">хочется дочитать</span>
          </h1>
          <p className="hero__lead">
            Опишите идею одним абзацем. Нейросеть напишет текст для ВКонтакте и промпт для иллюстрации,
            ComfyUI нарисует картинку по вашему workflow. Опубликуйте пост вручную без ключа VK или через API.
          </p>

          <div className="hero__actions">
            <button type="button" className="btn btn--primary btn--lg" onClick={onAddCommunity}>
              <Plus size={19} />
              Добавить паблик
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--lg"
              onClick={onStartDemo}
              disabled={demoLoading}
            >
              {demoLoading ? <Spinner size={18} /> : <Sparkles size={18} />}
              {demoCommunityExists ? 'Открыть демо-паблик' : demoMode ? 'Создать демо-паблик' : 'Попробовать демо-режим'}
            </button>
          </div>
          <p className="hero__note">
            <button type="button" className="link-btn" onClick={onSetup}>Открыть мастер настройки</button><br />
            {demoMode
              ? 'Демо-режим уже включён: можно пройти весь путь без ключей и ComfyUI.'
              : 'Для демо-режима не нужны ключи API, VK и установленный ComfyUI.'}{' '}
            <button type="button" className="link-btn" onClick={onOpenSettings}>
              Настроить вручную
            </button>
          </p>
        </div>

        <div className="hero__visual" aria-hidden="true">
          <div className="hero-orb hero-orb--one" />
          <div className="hero-orb hero-orb--two" />

          <div className="mock-post">
            <div className="mock-post__head">
              <div className="mock-avatar">
                <Sparkles size={18} />
              </div>
              <div>
                <div className="mock-post__name">Ваш паблик</div>
                <div className="mock-post__time">только что · ВКонтакте</div>
              </div>
              <div className="mock-post__dots">
                <span />
                <span />
                <span />
              </div>
            </div>
            <div className="mock-post__image">
              <div className="mock-post__image-glow" />
              <div className="mock-post__image-ring" />
              <div className="mock-post__image-wave" />
              <span className="mock-post__chip">
                <ImageIcon size={12} /> 1280 × 720
              </span>
            </div>
            <div className="mock-post__lines">
              <span style={{ width: '92%' }} />
              <span style={{ width: '78%' }} />
              <span style={{ width: '54%' }} />
            </div>
            <div className="mock-post__actions">
              <span>
                <Heart size={14} /> 128
              </span>
              <span>
                <MessageCircle size={14} /> 14
              </span>
              <span>
                <Share2 size={14} /> 6
              </span>
            </div>
          </div>

          <div className="float-card float-card--top">
            <span className="float-card__icon float-card__icon--violet">
              <Sparkles size={15} />
            </span>
            <div>
              <strong>Текст и промпт готовы</strong>
              <span>модель · 4 секунды</span>
            </div>
            <Check size={15} className="float-card__check" />
          </div>

          <div className="float-card float-card--mid">
            <span className="float-card__icon float-card__icon--blue">
              <ImageIcon size={15} />
            </span>
            <div>
              <strong>Иллюстрация сгенерирована</strong>
              <span>ComfyUI · HTTP API · SDXL workflow</span>
            </div>
            <Check size={15} className="float-card__check" />
          </div>

          <div className="float-card float-card--bottom">
            <span className="float-card__icon float-card__icon--green">
              <Send size={15} />
            </span>
            <div>
              <strong>Опубликовано в паблике</strong>
              <span>VK API · с фото и текстом</span>
            </div>
            <Check size={15} className="float-card__check" />
          </div>
        </div>
      </section>

      <section className="steps-row">
        {STEPS.map((step, index) => (
          <div className="step-card" key={step.n}>
            <div className="step-card__top">
              <span className="step-card__num">{step.n}</span>
              {index < STEPS.length - 1 ? <ArrowRight size={15} className="step-card__arrow" /> : null}
            </div>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
