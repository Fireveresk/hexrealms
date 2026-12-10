/**
 * Общие хелперы e2e (issue 8): e2e-сервер поднят в own-auth режиме
 * (см. playwright.config.ts), поэтому каждый тестовый игрок — результат
 * POST /v1/auth/register. Email уникален на тест; пароль фиксированный.
 */
import { expect, test, type APIRequestContext } from "playwright/test";

export const API = process.env.VITE_API_URL ?? "http://localhost:7101";
export const PASSWORD = "пароль-123456";

export interface Player {
  playerId: string;
  token: string;
}

/** Регистрирует игрока; email детерминированно уникален внутри теста. */
export async function register(request: APIRequestContext, name: string): Promise<Player> {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await request.post(`${API}/v1/auth/register`, {
    data: { email: `${name}-${suffix}@e2e.hexrealms`, password: PASSWORD },
  });
  expect(res.status(), `register ${name}: ${await res.text()}`).toBe(201);
  return (await res.json()) as Player;
}

/** POST /v1/commands с авторизацией игрока. */
export async function postCommand(
  request: APIRequestContext,
  player: Player,
  command: unknown,
): Promise<Response> {
  return request.post(`${API}/v1/commands`, {
    data: command,
    headers: { authorization: `Bearer ${player.token}` },
  });
}

/**
 * Кладёт токен и worldId в localStorage до загрузки страницы — клиент
 * подключается к миру как этот игрок (тот же путь resume, что в проде,
 * плюс авторизация own-auth).
 */
export async function bootClient(
  page: import("playwright/test").Page,
  worldId: string,
  player: Player,
): Promise<void> {
  await page.addInitScript(
    ([id, token]) => {
      localStorage.setItem("hexrealms.worldId", id);
      localStorage.setItem("hexrealms.token", token);
    },
    [worldId, player.token] as [string, string],
  );
  await page.goto("/");
  await expect(page.getByTestId("hud")).toBeVisible();
  // Ходы через API дойдут до клиента только по WS — дожидаемся подключения
  // (текст «онлайн» — в обёртке точки соединения).
  await expect(page.getByTestId("hud")).toContainText("онлайн");
}

/** Уникальное имя для теста (для email регистрации). */
export function testName(): string {
  return test.info().title.replace(/[^a-zа-яё0-9]+/gi, "-").slice(0, 40).toLowerCase();
}
