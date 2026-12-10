# syntax=docker/dockerfile:1
# Образ игрового сервера HEXREALMS (хвост Sprint 2: деплой).
#
# Сборка (из корня репозитория):
#   docker build -t hexrealms-server .
# Запуск:
#   docker run -p 7101:7101 \
#     -e AUTH_MODE=own -e AUTH_SECRET=<секрет> \
#     -e DATABASE_URL=postgres://hexrealms:hexrealms@<host>:5432/hexrealms \
#     hexrealms-server
# Без DATABASE_URL сервер работает на in-memory персистентности (демо-режим).

FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

# Сначала манифесты — слой зависимостей кэшируется отдельно от исходников.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/game-server ./apps/game-server
RUN pnpm install --frozen-lockfile

# «...» — пакет и ЕГО зависимости (контракты/домен/контент).
RUN pnpm --filter @hexrealms/game-server... build

# Изолированный продовый каталог: prod-зависимости + workspace-пакеты
# встроены (--legacy — актуальный API deploy в pnpm 10).
RUN pnpm --filter @hexrealms/game-server deploy --legacy --prod /prod

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=7101
WORKDIR /app
COPY --from=build /prod ./
EXPOSE 7101
USER node
CMD ["node", "apps/game-server/dist/main.js"]
