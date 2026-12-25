import { api } from './api';

export type VkProof = { ticket: string; state: string; code: string; deviceId: string };
const pages = 'https://echpochmachyo.github.io';

export async function loginVkId(): Promise<VkProof> {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(3001|5173)$/.test(location.origin)) {
    throw new Error('Для входа через VK ID откройте GenPanel на http://localhost:3001 или http://localhost:5173.');
  }
  const popup = window.open('about:blank', '_blank', 'popup,width=540,height=720');
  if (!popup) throw new Error('Разрешите всплывающие окна для GenPanel и повторите вход.');
  let cleanup: (() => void) | undefined;
  try {
    const { ticket, state, url } = await api.startVkId();
    return await new Promise<VkProof>((resolve, reject) => {
      function receive(event: MessageEvent) {
        if (event.origin !== pages || event.source !== popup) return;
        const data = event.data;
        if (data?.type === 'genpanel:ready') {
          popup?.postMessage({ type: 'genpanel:wait', state }, pages);
          return;
        }
        if (data?.type !== 'genpanel:vk' || data.state !== state) return;
        if (data.error || typeof data.code !== 'string' || typeof data.deviceId !== 'string') {
          reject(new Error('VK ID не вернул код входа. Проверьте согласие на доступ и настройки приложения.'));
          return;
        }
        resolve({ ticket, state, code: data.code, deviceId: data.deviceId });
      }
      const deadline = Date.now() + 300_000;
      const timer = window.setInterval(() => {
        if (popup.closed || Date.now() >= deadline) reject(new Error('Окно VK ID закрыто или время входа истекло.'));
      }, 500);
      window.addEventListener('message', receive);
      cleanup = () => {
        window.removeEventListener('message', receive);
        window.clearInterval(timer);
      };
      popup.location.replace(url);
    });
  } finally {
    cleanup?.();
    popup.close();
  }
}
