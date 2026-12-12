/**
 * Экран героя (Sprint 2, issue 7): уровень/опыт, итоговые статы
 * (база уровня + усиления + экипировка), усиления, слоты экипировки,
 * инвентарь с кнопками надевания.
 */
import {
  ATTRIBUTE_DEFS,
  EQUIP_SLOTS,
  PERKS,
  applyAttributes,
  applyEquipment,
  describeItemEffects,
  itemById,
  levelForExperience,
  playerStats,
} from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { playerAvatarLayers } from "../game/avatar.js";
import { theme } from "../content.js";

const SLOT_ORDER = EQUIP_SLOTS;
const SLOT_LABELS: Record<string, string> = {
  weapon: "Оружие",
  shield: "Щит",
  helmet: "Шлем",
  armor: "Броня",
  hands: "Руки",
  legs: "Ноги",
  belt: "Пояс",
  amulet: "Амулет",
  earrings: "Серьги",
  consumable: "Расходник",
};
const STAT_LABELS: Array<[keyof ReturnType<typeof playerStats>, string]> = [
  ["maxHp", "HP"],
  ["attack", "Атака"],
  ["defense", "Защита"],
  ["speed", "Скорость"],
];

export function HeroScreen() {
  const { view, playerName } = useGameStore();
  if (!view) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm" data-testid="hero-screen">
        загрузка мира…
      </div>
    );
  }

  const level = levelForExperience(view.experience);
  const base = playerStats(level, view.hero.perks);
  const equippedIds = SLOT_ORDER.map((s) => view.inventory.equipment[s]).filter(
    (id): id is string => id !== null,
  );
  const stats = applyEquipment(applyAttributes(base, view.hero.attributes), equippedIds);

  /** Слот «куклы»: экипирован — клик снимает предмет. */
  const renderSlot = (slot: (typeof SLOT_ORDER)[number]) => {
    const id = view.inventory.equipment[slot];
    const item = id ? itemById(id) : undefined;
    return (
      <button
        key={slot}
        type="button"
        disabled={!item}
        onClick={() => id && void gameStore.unequipItem(id)}
        className="rounded bg-slate-900/70 border border-slate-800 px-2 py-1 text-left text-xs active:bg-slate-800 disabled:opacity-60"
        data-testid={`hero-slot-${slot}`}
        title={
          item
            ? `${item.name} — ${describeItemEffects(item)}. Клик — снять.`
            : `${SLOT_LABELS[slot]} — пустой слот. Найдите предмет в сокровищах.`
        }
      >
        <span className="block text-[10px] uppercase tracking-wide text-slate-500">
          {SLOT_LABELS[slot]}
        </span>
        <span className={item ? "text-amber-300" : "text-slate-600"}>
          {item ? `${item.name} · снять` : "— пусто —"}
        </span>
      </button>
    );
  };

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-4 text-sm"
      data-testid="hero-screen"
    >
      <section data-testid="hero-stats">
        <div className="flex items-center gap-3">
          {/* Аватар героя со слоями экипировки (правка приёмки MVP). */}
          {(() => {
            const layers = playerAvatarLayers(theme, view.inventory.equipment);
            if (!layers) return null;
            return (
              <span
                className="relative inline-block h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-900"
                data-testid="hero-avatar"
              >
                {layers.map((src) => (
                  <img
                    key={src}
                    src={src}
                    alt=""
                    width={80}
                    height={80}
                    className="pixel-art absolute inset-0"
                  />
                ))}
              </span>
            );
          })()}
          <div>
            <p className="text-base font-semibold">
              {playerName ?? theme.playerName} · ур. {level}
            </p>
        <p className="text-xs text-slate-400">
          ◈ {view.gold} · XP {view.experience} (до ур. {level + 1}: {level * 100 + 100 - view.experience})
        </p>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {STAT_LABELS.map(([key, label]) => (
            <div key={key} className="rounded-lg bg-slate-900/70 border border-slate-800 px-2 py-1.5 text-center">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">{label}</p>
              <p className="tabular-nums font-semibold">{stats[key]}</p>
            </div>
          ))}
        </div>
          </div>
        </div>
      </section>

      <section data-testid="hero-attributes">
        <p className="font-semibold mb-1">Характеристики</p>
        {view.hero.attributePoints > 0 && (
          <p className="text-xs text-violet-300 mb-1" data-testid="attr-points">
            Свободные очки: {view.hero.attributePoints} — распределите по характеристикам
          </p>
        )}
        <ul className="flex flex-col gap-1">
          {ATTRIBUTE_DEFS.map((def) => {
            const value = view.hero.attributes[def.key];
            const canRaise = view.hero.attributePoints > 0;
            return (
              <li
                key={def.key}
                data-testid={`attr-${def.key}`}
                className="flex items-center justify-between rounded bg-slate-900/70 border border-slate-800 px-2 py-1.5"
              >
                <div className="text-xs">
                  <span className="font-medium">{def.name}</span>
                  <span className="text-slate-500"> — {def.description}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-semibold" data-testid={`attr-value-${def.key}`}>
                    {value}
                  </span>
                  <button
                    type="button"
                    disabled={!canRaise}
                    onClick={() => void gameStore.raiseAttribute(def.key)}
                    className="rounded border border-violet-700 bg-violet-950/50 px-2 py-0.5 text-xs text-violet-200 active:bg-violet-900/60 disabled:opacity-40"
                    data-testid={`attr-raise-${def.key}`}
                    title={canRaise ? `+1 к ${def.name}` : "нет свободных очков"}
                  >
                    +
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section data-testid="hero-perks">
        <p className="font-semibold mb-1">Ветка прокачки</p>
        <ul className="flex flex-col gap-1">
          {PERKS.map((perk) => {
            const owned = view.hero.perks.includes(perk.id);
            const canPick = view.hero.pendingPerkChoice && !owned;
            return (
              <li key={perk.id} data-testid={`perk-node-${perk.id}`}>
                <button
                  type="button"
                  disabled={!canPick}
                  onClick={() => canPick && void gameStore.choosePerk(perk.id)}
                  className={`w-full rounded border px-2 py-1.5 text-left text-xs ${
                    owned
                      ? "bg-emerald-950/60 border-emerald-800"
                      : canPick
                        ? "bg-violet-950/50 border-violet-700 active:bg-violet-900/60"
                        : "bg-slate-900/70 border-slate-800 opacity-60"
                  }`}
                  data-testid={`perk-pick-${perk.id}`}
                  title={`${perk.name}: ${perk.description}`}
                >
                  <span className="font-medium">{owned ? "✓ " : ""}{perk.name}</span>
                  <span className="text-slate-400"> — {perk.description}</span>
                  {!owned && (
                    <span className="block text-[10px] text-slate-500">
                      {canPick ? "нажмите, чтобы выбрать" : "откроется при левел-апе"}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section data-testid="hero-equipment">
        <p className="font-semibold mb-1">Экипировка</p>
        {/* «Кукла» (issue #14): слоты вокруг портрета, как в классических RPG.
            Портрет общий с hero-stats; при клике по экипированному слоту —
            снять. */}
        <div className="flex items-start justify-center gap-3">
          <div className="flex flex-col gap-1 w-32">
            {(["weapon", "shield", "hands", "belt"] as const).map(renderSlot)}
          </div>
          {(() => {
            const layers = playerAvatarLayers(theme, view.inventory.equipment);
            if (!layers) return null;
            return (
              <span
                className="relative inline-block h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 self-center"
                data-testid="hero-doll"
              >
                {layers.map((src) => (
                  <img
                    key={src}
                    src={src}
                    alt=""
                    width={96}
                    height={96}
                    className="pixel-art absolute inset-0"
                  />
                ))}
              </span>
            );
          })()}
          <div className="flex flex-col gap-1 w-32">
            {(["helmet", "armor", "legs", "amulet", "earrings"] as const).map(renderSlot)}
          </div>
        </div>
      </section>

      <section data-testid="hero-inventory">
        <p className="font-semibold mb-1">Инвентарь</p>
        {view.inventory.items.length === 0 ? (
          <p className="text-xs text-slate-500">пусто — ищите сокровища и сундуки</p>
        ) : (
          <div className="flex flex-col gap-1">
            {view.inventory.items.map((id) => {
              const item = itemById(id);
              if (!item) return null;
              if (item.slot === "consumable") {
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => void gameStore.useItem(id)}
                    className="flex items-center justify-between rounded bg-emerald-950/60 border border-emerald-800 px-2 py-1.5 text-left text-xs text-emerald-100 active:bg-emerald-900"
                    data-testid={`hero-item-${id}`}
                    title={`${item.name} — ${describeItemEffects(item)}. Применяется в бою.`}
                  >
                    <span>🧪 {item.name} — применить в бою</span>
                    <span className="text-slate-500">{SLOT_LABELS[item.slot]}</span>
                  </button>
                );
              }
              const equipped = view.inventory.equipment[item.slot] === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() =>
                    void (equipped ? gameStore.unequipItem(id) : gameStore.equipItem(id))
                  }
                  className="flex items-center justify-between rounded bg-slate-900/70 border border-slate-800 px-2 py-1.5 text-left text-xs active:bg-slate-800"
                  data-testid={`hero-item-${id}`}
                  title={`${item.name} — ${describeItemEffects(item)}. Клик — ${equipped ? "снять" : "надеть"}.`}
                >
                  <span>
                    {equipped ? "✓ " : ""}
                    {item.name}
                    {equipped ? " · снять" : ""}
                  </span>
                  <span className="text-slate-500">{SLOT_LABELS[item.slot]}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
