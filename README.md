# HEXREALMS

Модульная браузерная 2D RPG (hex-карта, пошаговые бои, roguelike-элементы).

Принципы (см. мастер-спецификацию):

- Gameplay Core отделён от Presentation и Content.
- Игровой сервер — единственный источник истины; fog of war серверный.
- Вся генерация детерминирована: seed + версия алгоритма.
- Конфиги и контент версионируются и валидируются (Zod).

## Структура

- `apps/web` — клиент (Sprint 1)
- `apps/game-server` — авторитетный игровой сервер (Sprint 1)
- `apps/api` — HTTP API (Sprint 1)
- `packages/game-domain` — чистое доменное ядро: hex-математика, RNG, генерация миров. Без внешних зависимостей (контролируется `scripts/check-boundaries.mjs`).
- `packages/game-contracts` — Zod-схемы протокола клиент↔сервер, `PROTOCOL_VERSION`.
- `packages/game-content`, `packages/game-ui`, `packages/game-renderer` — Sprint 1+/фаза 3.
- `content/themes`, `content/scenarios` — пакеты контента (фаза 3).
- `docs/decisions` — ADR (начиная со спайков Sprint 0).

## Команды

```bash
pnpm install
pnpm check            # boundary-чек + typecheck всех пакетов
pnpm -r build         # сборка
pnpm -r test          # unit-тесты (Vitest)
```

## Статус

Sprint 0: монорепо, CI, hex-ядро, генерация мира, контракты — завершён, код в `packages/game-domain` и `packages/game-contracts`.
