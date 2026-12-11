/**
 * Проекция боя для клиента (issues 16/19): общая для CombatStarted-события
 * и CombatView, чтобы актёры с умениями/перезарядками не расходились.
 */
import type { CombatActorView, CombatView } from "@hexrealms/game-contracts";
import { POWER_STRIKE, currentActor, type Combatant } from "@hexrealms/game-domain";
import type { CombatEntry } from "./store.js";

const ABILITY_NAMES: Record<string, string> = {
  [POWER_STRIKE.abilityId]: "Мощный удар",
};
const ABILITY_COOLDOWNS: Record<string, number> = {
  [POWER_STRIKE.abilityId]: POWER_STRIKE.cooldownRounds,
};

/** Боец в клиентской проекции; remainingRounds считается от текущего раунда. */
export function toCombatActorView(actor: Combatant, round: number): CombatActorView {
  return {
    id: actor.id,
    name: actor.name,
    side: actor.side,
    hp: actor.hp,
    maxHp: actor.maxHp,
    abilities: actor.abilities.map((abilityId) => {
      const cooldownRounds = ABILITY_COOLDOWNS[abilityId] ?? 1;
      const lastUsedRound = actor.cooldowns[abilityId] ?? -Infinity;
      return {
        abilityId,
        name: ABILITY_NAMES[abilityId] ?? abilityId,
        cooldownRounds,
        remainingRounds: Math.max(0, cooldownRounds - (round - lastUsedRound)),
      };
    }),
  };
}

/** Проекция активного боя (GET /v1/combats/:id). youActorId — актор
 *  запрашивающего игрока в PvP (issue #8); в PvE не передаётся. */
export function buildCombatView(entry: CombatEntry, youActorId?: string): CombatView {
  const { combat } = entry;
  return {
    combatId: entry.combatId,
    worldId: entry.worldId,
    state: combat.phase,
    round: combat.round,
    actors: combat.actors.map((a) => toCombatActorView(a, combat.round)),
    currentActorId: currentActor(combat)?.id ?? null,
    log: combat.log,
    ...(entry.pvp ? { pvp: true } : {}),
    ...(youActorId ? { youActorId } : {}),
  };
}
