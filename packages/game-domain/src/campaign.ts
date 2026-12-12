/**
 * Кампания (Sprint 4, issue #12): детерминированная цепочка заданий
 * (квестов) поверх обычного мира. Решение Boss'а по scope: процедурная
 * цепочка заданий с целями — охота (победы в боях), сбор (сокровища/сундуки),
 * глубины (пройденные данжи). Генерация — от сида мира (namespacedRng),
 * без Math.random: один сид → одна цепочка на любой платформе.
 */
import { namespacedRng } from "./rng.js";

export type CampaignQuestType = "hunt" | "collect" | "delve";

/** Спецификация задания (генерация); прогресс живёт в состоянии сервера. */
export interface CampaignQuestSpec {
  id: string;
  type: CampaignQuestType;
  target: number;
}

export interface CampaignSpec {
  quests: CampaignQuestSpec[];
}

/** Фиксированный каркас цепочки: чередуем типы, нарастили сложность в конце. */
const QUEST_CHAIN: readonly CampaignQuestType[] = [
  "hunt",
  "collect",
  "hunt",
  "delve",
  "collect",
  "hunt",
];

/** Сколько заданий в кампании. */
export const CAMPAIGN_QUEST_COUNT = QUEST_CHAIN.length;

/** Цепочка заданий кампании для сида мира. Детерминирована. */
export function generateCampaign(seed: string): CampaignSpec {
  const rng = namespacedRng(seed, "campaign");
  return {
    quests: QUEST_CHAIN.map((type, i) => ({
      id: `quest-${i}`,
      type,
      target:
        type === "hunt"
          ? 2 + Math.floor(i / 2) // 2, 3, 4 к финалу
          : type === "collect"
            ? 2 + rng.int(0, 1) // 2–3 сокровища
            : 1, // delve: на данный момент одна зачистка
    })),
  };
}

/** Короткое имя задания для трекера/HUD. */
export function questTitle(type: CampaignQuestType): string {
  switch (type) {
    case "hunt":
      return "Охота";
    case "collect":
      return "Сбор";
    case "delve":
      return "Глубины";
  }
}

/** Описание цели с числом. */
export function questDescription(type: CampaignQuestType, target: number): string {
  switch (type) {
    case "hunt":
      return `Победите в ${target} боях`;
    case "collect":
      return `Раздобудьте ${target} сокровищ`;
    case "delve":
      return `Зачистите данж и вернитесь (${target})`;
  }
}

/** Награда за задание: растёт с позицией в цепочке. */
export function questReward(index: number): { gold: number; experience: number } {
  return { gold: 40 + 20 * index, experience: 30 + 15 * index };
}

/** Финальная награда за прохождение всей цепочки. */
export const CAMPAIGN_FINAL_REWARD = { gold: 150, experience: 100 };
