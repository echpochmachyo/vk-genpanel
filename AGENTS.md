# GenPanel

Russian-language VK content studio. `server/` is an Express 5 API; `web/` is React 19 + Vite; both are strict TypeScript. Runtime data lives in `data/`, build output in `dist/`.

## GitHub

- После выполнения каждой задачи проверь изменения, создай коммит с изменениями этой задачи и отправь его в текущую ветку на GitHub (origin). Убедись, что коммит появился на GitHub. Если изменений нет, не создавай пустой коммит. Если отправка не удалась, сообщи об этом пользователю.

## Commands

- `npm run dev` — TSX server + Vite on 5173; Vite proxies `/api` and `/media` to `VITE_API_TARGET` or `http://localhost:3001`.
- `npm run typecheck` — checks both TS projects. There is no lint script.
- `npm run build` — runs typecheck, then web and server builds; use `npm start` to serve production.
- `npm test` — Vitest, server only (`server/test/**/*.test.ts`, Node env, forks); no frontend DOM tests.
- Focused test: `npm test -- server/test/<name>.test.ts`.
- Requires Node >=22.13.0 (uses built-in `node:sqlite`).

## Wiring and gotchas

- Real entrypoint: `server/src/index.ts` runs `initSchema()` → `seedExampleWorkflow()` → `recoverInterruptedState()` → `createApp()` listen. `app.ts` wires API routes and serves `dist/web`.
- Server uses NodeNext: TS imports need explicit `.js` extensions. Web uses bundler resolution without extensions.
- `config.ts` reads env/paths at import and `db.ts` opens SQLite eagerly. Tests importing db/app must mock `../src/config.js` with `DB_PATH: ':memory:'` and no-op `ensureDataDirs` (see `server/test/communityPrompt.test.ts`); otherwise they can touch real `data/genpanel.db`. Call `initSchema()` for schema/migrations.
- `initSchema()` runs idempotent `ensureColumn` migrations and one-time moves legacy global `settings.system_prompt` into `communities.system_prompt`, deleting the old key.
- External LLM/ComfyUI/VK calls are mocked (`fetchImpl`/`vi.stubGlobal`); tests need no external services. `cleanPostText.test.ts` imports `../../web/src/cleanPostText.js` into server Vitest.
- Demo mode is global and overrides real LLM/ComfyUI/VK even for real communities. Demo community `vkGroupId=900000001` is simulated.

## Domain constraints

- Prompts are per community; `null` means built-in. Do not reintroduce a global prompt setting.
- LLM provider is configurable OpenAI-compatible URL/key/model with legacy OpenRouter env/storage compatibility. Old DBs may still use `openrouter_api_key`; new fields are `openai_api_key`/`openai_base_url`. Public settings expose only key presence/hint. Secrets use AES-256-GCM (`enc:v1:`) with `APP_SECRET` or persisted `data/.secret`.
- Communities can exist without VK: a name is enough and address/ID is optional. Tokenless records store an empty token; without a VK ID they get a negative local `vk_group_id` and `ownerId=0`. Connecting a token later fills real VK data while preserving prompt/settings.
- Auto-publish requires a VK user token with `wall` + `photos` and editor/admin role, checked via `groups.getById` and `photos.getWallUploadServer`. Group tokens fail VK error 27. Non-demo publish without a token returns `VK_TOKEN_REQUIRED`. Stored VK errors include method and numeric code.
- Manual publishing is browser-only (`ManualPublishModal.tsx`, `manualExport.ts`): cleans text with `cleanPostText.ts`, re-encodes images through canvas, and keeps only pixel PNG chunks. It never changes originals, post status, or marks the post published. Combined clipboard data includes HTML/plain/image formats (image only for one photo); VK may accept only one format, so separate copy/download controls exist. Real VK paste is not automated-tested.
- User-facing UI and `README.md` are Russian; keep new copy and docs in Russian.
