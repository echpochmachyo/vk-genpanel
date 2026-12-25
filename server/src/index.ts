import fs from 'node:fs';
import { createApp } from './app.js';
import { DATA_DIR, PORT, WEB_DIST_DIR } from './config.js';
import { db, initSchema } from './db.js';
import { seedExampleWorkflow } from './services/seed.js';
import { getPublicSettings } from './services/settings.js';
import { recoverInterruptedState } from './store.js';

initSchema();
seedExampleWorkflow();
recoverInterruptedState();

const app = createApp();
const server = app.listen(PORT, () => {
  const settings = getPublicSettings();
  console.log('');
  console.log('  GenPanel запущен');
  console.log(`  Интерфейс:  http://localhost:${PORT}`);
  if (!fs.existsSync(WEB_DIST_DIR)) {
    console.log('  Сборка интерфейса не найдена: используйте npm run dev (Vite: http://localhost:5173) или npm run build.');
  }
  console.log(`  Данные:     ${DATA_DIR}`);
  console.log(`  Режим:      ${settings.demoMode ? 'демо' : 'боевой'}`);
  console.log(`  ComfyUI:    ${settings.comfyUrl} (HTTP API)`);
  console.log('');
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Порт ${PORT} уже занят. Остановите другой процесс или задайте PORT в файле .env.`);
  } else {
    console.error('Не удалось запустить сервер:', error);
  }
  process.exit(1);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nПолучен ${signal}, останавливаем сервер…`);
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
