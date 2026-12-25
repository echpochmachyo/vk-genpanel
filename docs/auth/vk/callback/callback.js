'use strict';
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
const statusText = document.querySelector('p');
const state = params.get('state');
const allowed = new Set(['http://localhost:3001', 'http://localhost:5173',
  'http://127.0.0.1:3001', 'http://127.0.0.1:5173']);
if (state && window.opener) {
  statusText.textContent = 'Возвращаемся в GenPanel…';
  const receive = (event) => {
    if (event.source !== window.opener || !allowed.has(event.origin) ||
        event.data?.type !== 'genpanel:wait' || event.data.state !== state) return;
    window.removeEventListener('message', receive);
    clearTimeout(timeout);
    window.opener.postMessage({
      type: 'genpanel:vk', state, code: params.get('code'),
      deviceId: params.get('device_id'), error: params.get('error')
    }, event.origin);
    statusText.textContent = 'Вернитесь в GenPanel. Это окно можно закрыть.';
  };
  const timeout = setTimeout(() => {
    window.removeEventListener('message', receive);
    statusText.textContent = 'Панель не ответила. Повторите вход из GenPanel на localhost (порт 3001 или 5173).';
  }, 30000);
  window.addEventListener('message', receive);
  // Сигнал готовности без параметров авторизации.
  window.opener.postMessage({ type: 'genpanel:ready' }, '*');
} else if (location.search || state || params.has('error')) {
  statusText.textContent = 'Связь с панелью потеряна. Закройте окно и повторите вход из GenPanel.';
}
