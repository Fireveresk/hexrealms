/**
 * Экран боя (issues 17/19): актёры с HP и подсветкой урона, выбор действия
 * (атака / умение с перезарядкой / отступление), лог, панель результата
 * с наградами и возвратом на карту. Полноценные анимации — фаза 3.
 */
import { useEffect, useRef, useState } from "react";
import { PERKS, itemById, perkById } from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { theme } from "../content.js";

// Подписи состояний и исходов — из словаря активного пака (issue 3).
const STATE_LABELS: Record<string, string> = {
  actor_turn: theme.ui["battle.state.actor_turn"]!,
  victory: theme.ui["battle.state.victory"]!,
  defeat: theme.ui["battle.state.defeat"]!,
  retreat: theme.ui["battle.state.retreat"]!,
};

const OUTCOME_TITLES: Record<string, string> = {
  victory: theme.ui["battle.result.victory"]!,
  defeat: theme.ui["battle.result.defeat"]!,
  retreat: theme.ui["battle.result.retreat"]!,
};

export function BattleScreen() {
  const { combat, lastCombatRewards, view } = useGameStore();
  // Левел-ап (issue 4): пока ждёт выбор усиления — показываем варианты.
  const perkOptions = view?.hero.pendingPerkChoice
    ? PERKS.filter((p) => !view.hero.perks.includes(p.id))
    : [];
  // Баффы (issue 7): имена выбранных перков и экипированных предметов.
  const buffParts: string[] = [];
  if (view) {
    for (const id of view.hero.perks) buffParts.push(perkById(id)?.name ?? id);
    for (const slot of ["weapon", "armor", "accessory"] as const) {
      const itemId = view.inventory.equipment[slot];
      if (itemId) buffParts.push(itemById(itemId)?.name ?? itemId);
    }
  }
  const buffSummary = buffParts.length > 0 ? `Бонусы: ${buffParts.join(" · ")}` : null;
  // id бойцов, потерявших HP с последней проекции: ключ — длина лога,
  // чтобы вспышка перезапускалась на каждом новом событии.
  const [flash, setFlash] = useState<Record<string, number>>({});
  const prevHpRef = useRef<Map<string, number> | null>(null);

  useEffect(() => {
    if (!combat) {
      prevHpRef.current = null;
      return;
    }
    const prev = prevHpRef.current;
    const next = new Map<string, number>();
    const hits: Record<string, number> = {};
    let changed = false;
    for (const actor of combat.actors) {
      const before = prev?.get(actor.id);
      if (before !== undefined && actor.hp < before) {
        hits[actor.id] = combat.log.length;
        changed = true;
      }
      next.set(actor.id, actor.hp);
    }
    prevHpRef.current = next;
    if (changed) setFlash((f) => ({ ...f, ...hits }));
  }, [combat]);

  if (!combat) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-400 text-sm"
        data-testid="battle-empty"
      >
        <p>Нет активного боя.</p>
        <p className="text-xs">Найдите на карте событие с боем и вступите в него.</p>
      </div>
    );
  }

  const terminal = combat.state === "victory" || combat.state === "defeat" || combat.state === "retreat";
  const player = combat.actors.find((a) => a.side === "player");

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto" data-testid="battle-screen">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Бой · раунд {combat.round}</h2>
        <span className="rounded-full bg-slate-800 px-3 py-1 text-xs">
          {STATE_LABELS[combat.state] ?? combat.state}
        </span>
      </div>

      {/* Баффы игрока (issue 7): усиления и экипировка, действующие в бою. */}
      {buffSummary && (
        <p className="text-[11px] text-violet-300/90" data-testid="combat-buffs">
          {buffSummary}
        </p>
      )}

      <div className="grid grid-cols-1 gap-2">
        {combat.actors.map((actor) => (
          <div
            key={actor.id}
            className={`rounded-lg border px-3 py-2 ${
              actor.side === "player"
                ? "border-sky-800 bg-sky-950/40"
                : "border-rose-900 bg-rose-950/30"
            } ${combat.currentActorId === actor.id ? "ring-2 ring-amber-400/70" : ""} ${
              flash[actor.id] === combat.log.length ? "hp-flash" : ""
            }`}
            data-testid={`actor-${actor.id}`}
          >
            <div className="flex justify-between text-sm">
              <span>
                {actor.name}
                {actor.side === "player" ? " (вы)" : ""}
              </span>
              <span className="tabular-nums">
                {actor.hp} / {actor.maxHp}
              </span>
            </div>
            <div className="mt-1 h-2 rounded bg-slate-800 overflow-hidden">
              <div
                className={`h-full ${actor.side === "player" ? "bg-sky-500" : "bg-rose-500"}`}
                style={{ width: `${Math.max(0, (actor.hp / actor.maxHp) * 100)}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      {terminal ? (
        <div
          className="rounded-lg border border-slate-700 bg-slate-900/70 p-3 flex flex-col gap-2"
          data-testid="combat-result"
        >
          <p className="text-sm font-semibold">{OUTCOME_TITLES[combat.state] ?? combat.state}</p>
          {perkOptions.length > 0 && (
            <div className="flex flex-col gap-1.5" data-testid="perk-choice">
              <p className="text-xs text-emerald-300">Новый уровень — выберите усиление:</p>
              {perkOptions.map((perk) => (
                <button
                  key={perk.id}
                  type="button"
                  className="rounded-lg bg-emerald-800 px-3 py-2 text-left text-xs text-white active:bg-emerald-700"
                  onClick={() => void gameStore.choosePerk(perk.id)}
                  data-testid={`perk-${perk.id}`}
                >
                  {perk.name} — {perk.description}
                </button>
              ))}
            </div>
          )}
          {combat.state === "victory" && lastCombatRewards && (
            <p className="text-xs text-amber-300" data-testid="combat-rewards">
              Награды: +{lastCombatRewards.gold} золота, +{lastCombatRewards.experience} опыта
            </p>
          )}
          <button
            type="button"
            className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white active:bg-sky-800"
            onClick={() => gameStore.closeCombat()}
            data-testid="back-to-map"
          >
            К карте
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              className="flex-1 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white active:bg-amber-700"
              onClick={() => void gameStore.attack()}
              data-testid="attack-button"
            >
              Атака
            </button>
            {player?.abilities.map((ability) => (
              <button
                key={ability.abilityId}
                type="button"
                disabled={ability.remainingRounds > 0}
                className="flex-1 rounded-lg bg-violet-700 px-4 py-2 text-sm font-medium text-white active:bg-violet-800 disabled:opacity-40"
                onClick={() => void gameStore.useAbility(ability.abilityId)}
                data-testid={`ability-${ability.abilityId}`}
              >
                {ability.remainingRounds > 0
                  ? `${ability.name} · ${ability.remainingRounds} раунд.`
                  : ability.name}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="rounded-lg bg-slate-700 px-4 py-2 text-sm font-medium text-slate-200 active:bg-slate-600"
            onClick={() => void gameStore.retreat()}
            data-testid="retreat-button"
          >
            Отступить
          </button>
        </div>
      )}

      <div className="flex-1 min-h-24 rounded-lg border border-slate-800 bg-slate-900/60 p-2 text-xs leading-5 overflow-y-auto" data-testid="combat-log">
        {combat.log.map((line, i) => (
          <p key={i} className="text-slate-300">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
