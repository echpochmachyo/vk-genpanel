export type Theme = 'classic' | 'graphite';
const key = 'genpanel:theme';

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
    theme === 'graphite' ? '#141414' : '#090b12');
}

export function initTheme() {
  try {
    applyTheme(localStorage.getItem(key) === 'graphite' ? 'graphite' : 'classic');
  } catch {
    applyTheme('classic');
  }
}

export function chooseTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem(key, theme);
    return true;
  } catch {
    return false;
  }
}
