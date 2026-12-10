# ADR-003: Аутентификация — Supabase Auth, верификация JWT на game-server (RS256/JWKS, fallback HS256)

- Статус: принято (после спайка, см. «Проверка»)
- Дата: 2026-12-10
- Контекст: spike issue 9 из плана MVP. Спека: «authentication: Supabase Auth».

## Решение

Клиент проходит аутентификацию через Supabase Auth (email/OAuth — по
выбору продукта). `apps/game-server` сам валидирует JWT из заголовка
`Authorization: Bearer …` **локально, без сетевого запроса к Auth** и
без внешних npm-зависимостей (только `node:crypto`):

- **RS256 через JWKS** — основной режим. С 2025-05-01 новые проекты
  Supabase по умолчанию подписаны асимметричными ключами; публичные
  ключи публикуются на `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`,
  верификация по `kid` из заголовка токена. Кэш JWKS с TTL 10 минут.
  Ожидаемые claims: `iss = https://<project-ref>.supabase.co/auth/v1`,
  `aud = "authenticated"`, `sub` = UUID игрока.
- **HS256 через shared secret** — legacy-режим (env `SUPABASE_JWT_SECRET`),
  только для dev и старых проектов. Supabase официально не рекомендует
  shared-secret для продакшена.

Конфигурация env: `SUPABASE_URL` (включает RS256, выводит issuer/jwksUrl)
или `SUPABASE_JWT_SECRET` (HS256); опционально `SUPABASE_AUDIENCE`.

`playerId = sub` — домен ничего не знает о Supabase, только про playerId.

## Подтверждено спайком

- `src/auth/jwt.ts`: верификация подписи (timingSafeEqual для HS256,
  createVerify для RS256), проверки `exp`, `iss`, `aud`, `sub`.
- `src/auth/jwks.ts`: JWKS-клиент с кэшем TTL 10 мин (как у клиентов
  Supabase), инжектируемый fetch для тестов.
- Защищённый эндпоинт `GET /v1/me`: 401 без токена / с мусором /
  с битой подписью / просроченный / чужой iss/aud; 200 с `playerId`
  при валидном токене; 503 если auth не сконфигурирован.
- 15 новых тестов (локально сгенерированные RSA-ключи, спайк не требует
  живого проекта Supabase); всего на сервере 22/22.

## Риски и митигация

1. **Ротация ключей Supabase.** Митигация: кэш JWKS короткий (10 мин),
   `kid` неизвестен → `unknown_key` → 401 + refetch; ротация
   прозрачна.
2. **Audience/issuer захардкожены по умолчанию.** Митигация: env
   `SUPABASE_AUDIENCE`, issuer выводится из `SUPABASE_URL`.
3. **Токен живёт 1 час по умолчанию.** Митигация: клиент обновляет
   сессию через supabase-js (refresh token), сервер проверяет exp —
   детали в Sprint 1 (issue 10).

## Проверка

2026-12-10: `pnpm --filter @hexrealms/game-server test` — 22/22
(в т.ч. RS256/HS256 roundtrip, негативы, JWKS-кэш, HTTP /v1/me).
