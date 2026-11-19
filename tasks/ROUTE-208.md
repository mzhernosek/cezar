# ROUTE-208

Статус: **Выполнена** (2026-11-19, ветка `feature/ai-routing`).

Приоритет P1.

## Объём по ТЗ

Advanced fallback for graph workflows preserving existing behavior.

## Зависимости

ROUTE-204/206

## Приёмка

Graph fallback сохраняет worktree. Завершённые nodes не повторяются, а последовательный fallback работает как прежде.

## Результат

Автоматический agent fallback (spec 2026-10-20) расширен на workflow graphs (ROUTE-208):

- при исчерпании квоты на agent-node графа задача передаётся следующему кандидату из Settings → Agents → Automatic fallback;
- вместо `continue-*` граф **переоткрывается на failed node** (`agentFallbackResume` + сохранённый `graphState`: cursor/outputs/loops/taken) — worktree и завершённые nodes сохраняются;
- sequential / quick-task путь через `continue-*` не изменён;
- routing читает step override и с graph workflow (первый agent с runner/model в walk order);
- UI/spec обновлены: graphs входят в scope fallback.

## Проверки

- `npm test -- packages/cezar/src/workflows/agent-fallback-run.test.ts packages/web/src/routes/settings/agents-fallback.test.tsx` — 42/42 (graph fallback на cursor без continue-*; sequential continue-* сохранён; worktree/outputs; UI scope).
- `npm run typecheck` — пройден.
- Полный `npm test` / `test:unit` / `build` / `test:package` — не запускались (ограничение чата: только новые/затронутые тесты).
