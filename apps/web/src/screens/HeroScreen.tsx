/**
 * Экран героя (Sprint 2, issue 7): уровень/опыт, итоговые статы
 * (база уровня + усиления + экипировка), усиления, слоты экипировки,
 * инвентарь с кнопками надевания.
 */
import {
  PERKS,
  applyEquipment,
  itemById,
  levelForExperience,
  perkById,
  playerStats,
  type EquipSlot,
} from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { theme } from "../content.js";

const SLOT_ORDER: EquipSlot[] = ["weapon", "armor", "accessory"];
const SLOT_LABELS: Record<EquipSlot, string> = {
  weapon: "Оружие",
  armor: "Броня",
  accessory: "Аксессуар",
};
const STAT_LABELS: Array<[keyof ReturnType<typeof playerStats>, string]> = [
  ["maxHp", "HP"],
  ["attack", "Атака"],
  ["defense", "Защита"],
  ["speed", "Скорость"],
];

export function HeroScreen() {
  const { view } = useGameStore();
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
  const stats = applyEquipment(base, equippedIds);

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-4 text-sm"
      data-testid="hero-screen"
    >
      <section data-testid="hero-stats">
        <p className="text-base font-semibold">
          {theme.playerName} · ур. {level}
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
      </section>

      <section data-testid="hero-perks">
        <p className="font-semibold mb-1">Усиления</p>
        {view.hero.perks.length === 0 ? (
          <p className="text-xs text-slate-500">нет — выбор откроется при левел-апе</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {view.hero.perks.map((id) => {
              const perk = perkById(id);
              return (
                <li key={id} className="rounded bg-slate-900/70 border border-slate-800 px-2 py-1 text-xs">
                  <span className="font-medium">{perk?.name ?? id}</span>
                  <span className="text-slate-400"> — {perk?.description ?? ""}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section data-testid="hero-equipment">
        <p className="font-semibold mb-1">Экипировка</p>
        <div className="flex flex-col gap-1">
          {SLOT_ORDER.map((slot) => {
            const id = view.inventory.equipment[slot];
            const item = id ? itemById(id) : undefined;
            return (
              <div
                key={slot}
                className="flex items-center justify-between rounded bg-slate-900/70 border border-slate-800 px-2 py-1 text-xs"
              >
                <span className="text-slate-400">{SLOT_LABELS[slot]}</span>
                <span className={item ? "text-amber-300" : "text-slate-600"}>
                  {item ? item.name : "— пусто —"}
                </span>
              </div>
            );
          })}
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
              const equipped = view.inventory.equipment[item.slot] === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={equipped}
                  onClick={() => void gameStore.equipItem(id)}
                  className="flex items-center justify-between rounded bg-slate-900/70 border border-slate-800 px-2 py-1.5 text-left text-xs active:bg-slate-800 disabled:opacity-50"
                  data-testid={`hero-item-${id}`}
                >
                  <span>
                    {equipped ? "✓ " : ""}
                    {item.name}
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
