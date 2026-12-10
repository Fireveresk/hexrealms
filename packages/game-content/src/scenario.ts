/**
 * Allowlist параметров сценария (D3): строгая схема — неизвестный ключ
 * ломает загрузку, а не молча игнорируется.
 */
import { z } from "zod";

export const ScenarioTuningSchema = z
  .object({
    /** Сдвиг числа врагов в случайной встрече (может уйти в минус, min 1 враг). */
    enemyCountBonus: z.number().int().min(-1).max(3).default(0),
    /** Сдвиг тира врагов (-1..1), клампится в 1..3. */
    enemyTierBias: z.number().int().min(-1).max(1).default(0),
    goldMultiplier: z.number().min(0.1).max(10).default(1),
    experienceMultiplier: z.number().min(0.1).max(10).default(1),
    /** Бонус качества лута в данже, 1 — как мировой. */
    dungeonLootBonus: z.number().min(1).max(5).default(1),
  })
  .strict();
export type ScenarioTuning = z.infer<typeof ScenarioTuningSchema>;

export const DEFAULT_SCENARIO_TUNING: ScenarioTuning = ScenarioTuningSchema.parse({});
