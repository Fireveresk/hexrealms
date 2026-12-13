/**
 * Экран боя (issues 17/19, GH #1 — анимации фазы 3): актёры с HP,
 * анимированными выпадом атакующего, вылетом урона и гашением павших;
 * выбор действия (атака / умение / отступление), лог, панель результата
 * с наградами и возвратом на карту. Анимации — CSS-твины по структурированным
 * эффектам события CombatActionResolved (без парсинга строк лога).
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { EQUIP_SLOTS, PERKS, itemById, perkById } from "@hexrealms/game-domain";
import { enemySpriteSlot, themeSprite, type SpriteSlot, type ThemePack } from "@hexrealms/game-content";
import { gameStore, useGameStore } from "../game/store.js";
import { playerAvatarLayers } from "../game/avatar.js";
import { theme } from "../content.js";
import { playSound } from "../audio.js";

/** Тир врага по maxHp (движок: 8 + tier*7 → 15/22/29) — для слота спрайта. */
function enemySlot(maxHp: number): SpriteSlot {
  const tier = Math.min(3, Math.max(1, Math.round((maxHp - 8) / 7)));
  return (`enemy-t${tier}`) as SpriteSlot;
}

/** Аватар актёра: спрайт слота из темы (GH #2); без слота — null.
 *  Враг (issue #16): моделька по имени («Гоблин 1» → enemy-N), фолбэк — тир. */
function actorAvatarSrc(
  themePack: ThemePack,
  side: "player" | "enemy",
  maxHp: number,
  enemyName?: string,
): string | null {
  let slot: SpriteSlot;
  if (side === "player") {
    slot = "hero";
  } else {
    slot =
      (enemyName ? enemySpriteSlot(themePack, enemyName) : null) ?? enemySlot(maxHp);
  }
  const def = themeSprite(themePack, slot);
  return def?.type === "image" ? def.src : null;
}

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
  const { combat, lastCombatRewards, lastDeathPenalty, view, combatFx, lastPvpResult } = useGameStore();
  // Левел-ап (issue 4): пока ждёт выбор усиления — показываем варианты.
  const perkOptions = view?.hero.pendingPerkChoice
    ? PERKS.filter((p) => !view.hero.perks.includes(p.id))
    : [];
  // Баффы (issue 7): имена выбранных перков и экипированных предметов.
  const buffParts: string[] = [];
  if (view) {
    for (const id of view.hero.perks) buffParts.push(perkById(id)?.name ?? id);
    for (const slot of EQUIP_SLOTS) {
      const itemId = view.inventory.equipment[slot];
      if (itemId) buffParts.push(itemById(itemId)?.name ?? itemId);
    }
  }
  const buffSummary = buffParts.length > 0 ? `Бонусы: ${buffParts.join(" · ")}` : null;
  // id бойцов, потерявших HP с последней проекции: ключ — длина лога,
  // чтобы вспышка перезапускалась на каждом новом событии.
  const [flash, setFlash] = useState<Record<string, number>>({});
  const prevHpRef = useRef<Map<string, number> | null>(null);
  const prevStateRef = useRef<string | null>(null);

  useEffect(() => {
    if (!combat) {
      prevHpRef.current = null;
      prevStateRef.current = null;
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
        // Звук боя (GH #6): урон по врагу — hit, по игроку — hurt, падение — death.
        playSound(actor.side === "player" ? "hurt" : "hit");
        if (actor.hp === 0) playSound("death");
      }
      next.set(actor.id, actor.hp);
    }
    prevHpRef.current = next;
    if (changed) setFlash((f) => ({ ...f, ...hits }));
    // Исход боя: переход состояния — один характерный звук.
    const prevState = prevStateRef.current;
    if (prevState && prevState !== combat.state) {
      if (combat.state === "victory") playSound("reward");
      else if (combat.state === "defeat") playSound("error");
      else if (combat.state === "retreat") playSound("click");
    }
    prevStateRef.current = combat.state;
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
  // PvP (issue #8): актор запросившего игрока — youActorId ("player" в PvE).
  const yourActorId = combat.youActorId ?? "player";
  const you = combat.actors.find((a) => a.id === yourActorId);
  // Очередь — по currentActorId в обоих режимах: сервер прогоняет автоходы
  // врагов до очереди игрока ещё при старте боя (issue #20: индикация PvE).
  const yourTurn = combat.currentActorId === yourActorId;
  const youWon =
    combat.state === "victory"
      ? you?.side === "player"
      : combat.state === "defeat"
        ? you?.side === "enemy"
        : false;
  // Рейтинг (issue #17): дельта рейтинга по исходу PvP-поединка.
  const myPlayerId = view?.playerId ?? null;
  const myPvpSide =
    lastPvpResult && myPlayerId
      ? lastPvpResult.winnerPlayerId === myPlayerId
        ? "winner"
        : lastPvpResult.loserPlayerId === myPlayerId
          ? "loser"
          : null
      : null;

  // Анимации последнего действия (GH #1): только свежий ответ сервера —
  // по совпадению ключа с длиной лога, иначе твины перезапускались бы
  // при любом перерендере.
  const fx =
    combatFx && combatFx.combatId === combat.combatId && combatFx.logLength === combat.log.length
      ? combatFx
      : null;
  const lungingSources = new Set(fx?.effects.map((e) => e.sourceId) ?? []);
  const floatersByTarget = new Map<string, number[]>();
  for (const e of fx?.effects ?? []) {
    const list = floatersByTarget.get(e.targetId) ?? [];
    list.push(e.amount);
    floatersByTarget.set(e.targetId, list);
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto" data-testid="battle-screen">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">
          {combat.pvp ? "PvP-поединок" : "Бой"} · раунд {combat.round}
        </h2>
        <span className="rounded-full bg-slate-800 px-3 py-1 text-xs">
          {STATE_LABELS[combat.state] ?? combat.state}
        </span>
      </div>

      {/* Чужая очередь (issue #8 — PvP, issue #20 — PvE): ждём ход противника. */}
      {!terminal && !yourTurn && (
        <p
          className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200"
          data-testid={combat.pvp ? "opponent-turn" : "enemy-turn"}
        >
          {combat.pvp ? "Ход соперника — ждите…" : "Ход врага — ждите…"}
        </p>
      )}
      {/* Своя очередь (issue #20): явная подпись вместо угадывания по кнопкам. */}
      {!terminal && yourTurn && (
        <p className="text-[11px] text-emerald-300/80" data-testid="your-turn">
          Ваш ход
        </p>
      )}

      {/* Баффы игрока (issue 7): усиления и экипировка, действующие в бою. */}
      {buffSummary && (
        <p className="text-[11px] text-violet-300/90" data-testid="combat-buffs">
          {buffSummary}
        </p>
      )}

      <div className="grid grid-cols-1 gap-2">
        {combat.actors.map((actor) => {
          const isLunging = lungingSources.has(actor.id);
          const lungeX = actor.side === "player" ? 14 : -14;
          const floaters = floatersByTarget.get(actor.id) ?? [];
          // PvP: оба бойца — герои, спрайт «hero» у обоих (issue #8).
          const spriteSide = combat.pvp ? "player" : actor.side;
          const avatarSrc = actorAvatarSrc(theme, spriteSide, actor.maxHp, actor.name);
          const avatarLayers =
            (actor.side === "player" || (combat.pvp && actor.id === yourActorId)) && view
              ? playerAvatarLayers(theme, view.inventory.equipment)
              : avatarSrc
                ? [avatarSrc]
                : null;
          return (
            <div
              key={actor.id}
              className={`relative rounded-lg border px-3 py-2 ${
                actor.side === "player"
                  ? "border-sky-800 bg-sky-950/40"
                  : "border-rose-900 bg-rose-950/30"
              } ${combat.currentActorId === actor.id ? "ring-2 ring-amber-400/70" : ""} ${
                flash[actor.id] === combat.log.length ? "hp-flash" : ""
              } ${isLunging ? "fx-lunge" : ""} ${actor.hp === 0 ? "fx-dead" : ""}`}
              style={isLunging ? ({ "--fx-lunge-x": `${lungeX}px` } as CSSProperties) : undefined}
              data-testid={`actor-${actor.id}`}
            >
              <div className="flex justify-between text-sm">
                <span className="flex items-center gap-2">
                  {avatarLayers && (
                    <span
                      className="relative inline-block h-7 w-7 overflow-hidden rounded border border-slate-700 bg-slate-900"
                      data-testid={`avatar-${actor.id}`}
                    >
                      {avatarLayers.map((src) => (
                        <img
                          key={src}
                          src={src}
                          alt=""
                          width={28}
                          height={28}
                          className="pixel-art absolute inset-0"
                        />
                      ))}
                    </span>
                  )}
                  {actor.name}
                  {actor.id === yourActorId ? " (вы)" : ""}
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
              {/* Вылет урона (GH #1): по одному числу на эффект цели. */}
              {floaters.map((amount, i) => (
                <span
                  key={`${combat.log.length}-${i}`}
                  className="fx-damage-float pointer-events-none absolute left-1/2 top-0 text-base font-bold text-amber-300 drop-shadow"
                >
                  −{amount}
                </span>
              ))}
            </div>
          );
        })}
      </div>

      {terminal ? (
        <div
          className="rounded-lg border border-slate-700 bg-slate-900/70 p-3 flex flex-col gap-2"
          data-testid="combat-result"
        >
          <p className="text-sm font-semibold" data-testid="combat-outcome">
            {combat.pvp
              ? combat.state === "retreat"
                ? "Отступление из поединка"
                : youWon
                  ? "Победа в поединке! Соперник повержен"
                  : "Поражение в поединке…"
              : (OUTCOME_TITLES[combat.state] ?? combat.state)}
          </p>
          {/* Рейтинг (issue #17): новый рейтинг по исходу PvP-поединка. */}
          {myPvpSide && lastPvpResult && (
            <p
              className={`text-xs tabular-nums ${
                myPvpSide === "winner" ? "text-emerald-300" : "text-rose-300"
              }`}
              data-testid="pvp-rating-result"
            >
              {myPvpSide === "winner"
                ? `Победа! Рейтинг: ${lastPvpResult.winnerRating}`
                : `Поражение. Рейтинг: ${lastPvpResult.loserRating}`}
            </p>
          )}
          {perkOptions.length > 0 && (
            <div className="flex flex-col gap-1.5 fx-pop" data-testid="perk-choice">
              <p className="text-xs text-emerald-300">Новый уровень — выберите усиление:</p>
              {perkOptions.map((perk) => (
                <button
                  key={perk.id}
                  type="button"
                  className="rounded-lg bg-emerald-800 px-3 py-2 text-left text-xs text-white active:bg-emerald-700"
                  onClick={() => {
                    playSound("confirm");
                    void gameStore.choosePerk(perk.id);
                  }}
                  data-testid={`perk-${perk.id}`}
                >
                  {perk.name} — {perk.description}
                </button>
              ))}
            </div>
          )}
          {combat.state === "victory" && lastCombatRewards && (
            <p
              key={`${combat.combatId}-${combat.log.length}`}
              className="fx-pop text-xs text-amber-300"
              data-testid="combat-rewards"
            >
              Награды: +{lastCombatRewards.gold} золота, +{lastCombatRewards.experience} опыта
            </p>
          )}
          {/* Штраф за смерть (issue #24): потери + куда возрождаемся. */}
          {combat.state === "defeat" && !combat.pvp && lastDeathPenalty && (
            <p
              key={`${combat.combatId}-${combat.log.length}-penalty`}
              className="fx-pop text-xs text-rose-300"
              data-testid="death-penalty"
            >
              Потеряно: {lastDeathPenalty.gold} золота, {lastDeathPenalty.experience} опыта ·
              возрождение на спавне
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
              disabled={!yourTurn}
              className="flex-1 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white active:bg-amber-700 disabled:opacity-40"
              onClick={() => void gameStore.attack()}
              data-testid="attack-button"
            >
              Атака
            </button>
            {you?.abilities.map((ability) => (
              <button
                key={ability.abilityId}
                type="button"
                disabled={ability.remainingRounds > 0 || !yourTurn}
                className="flex-1 rounded-lg bg-violet-700 px-4 py-2 text-sm font-medium text-white active:bg-violet-800 disabled:opacity-40"
                onClick={() => void gameStore.useAbility(ability.abilityId)}
                data-testid={`ability-${ability.abilityId}`}
                title={`${ability.name}: мощная атака с перезарядкой несколько раундов`}
              >
                {ability.remainingRounds > 0
                  ? `${ability.name} · ${ability.remainingRounds} раунд.`
                  : ability.name}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!yourTurn}
            className="rounded-lg bg-slate-700 px-4 py-2 text-sm font-medium text-slate-200 active:bg-slate-600 disabled:opacity-40"
            onClick={() => {
              playSound("click");
              void gameStore.retreat();
            }}
            data-testid="retreat-button"
          >
            Отступить
          </button>
          {/* Расходники (приёмка MVP): зелья из инвентаря прямо в бою. */}
          {view &&
            view.inventory.items
              .map((id) => itemById(id))
              .filter((item) => item?.slot === "consumable")
              .map((item) => (
                <button
                  key={item!.id}
                  type="button"
                  disabled={!yourTurn || (you ? you.hp >= you.maxHp : true)}
                  className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white active:bg-emerald-700 disabled:opacity-40"
                  onClick={() => void gameStore.useItem(item!.id)}
                  data-testid={`potion-${item!.id}`}
                >
                  🧪 {item!.name} (+{item!.use?.heal} HP)
                </button>
              ))}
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
