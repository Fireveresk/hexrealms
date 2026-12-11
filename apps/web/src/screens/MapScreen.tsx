/**
 * Экран карты (issue 17): Phaser-канвас внутри React-оболочки.
 * Обновления проекции → scene.setView; выбор гекса → инфо-чип.
 */
import { useEffect, useRef, useState } from "react";
import Phaser from "phaser";
import type { Terrain, WorldEventKind } from "@hexrealms/game-domain";
import { itemById, type EquipSlot } from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { eventAtPlayer } from "../game/moves.js";
import { WorldScene, type WorldSceneEvents } from "../phaser/WorldScene.js";
import { theme } from "../content.js";

interface SelectedHex {
  q: number;
  r: number;
  terrain: Terrain;
  fog: string;
}

// Подписи действий — из словаря активного пака (issue 3; расширение приёмки).
const SLOT_LABELS: Record<EquipSlot | "consumable", string> = {
  weapon: "оружие",
  shield: "щит",
  helmet: "шлем",
  armor: "броня",
  hands: "руки",
  legs: "ноги",
  belt: "пояс",
  amulet: "амулет",
  earrings: "серьги",
  consumable: "расходник",
};

const EVENT_ACTION_LABELS: Record<WorldEventKind, string> = {
  battle: theme.ui["action.battle"]!,
  dungeon: theme.ui["action.dungeon"]!,
  cave: theme.ui["action.cave"]!,
  treasure: theme.ui["action.treasure"]!,
  chest: theme.ui["action.chest"]!,
  quest: theme.ui["action.quest"]!,
};

export function MapScreen() {
  const { view, status, screen, dungeonRunId, inDungeon } = useGameStore();
  const containerRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Phaser.Game | null>(null);
  const [selected, setSelected] = useState<SelectedHex | null>(null);

  // Жизненный цикл Phaser-игры: создаём один раз, убиваем на размонтировании.
  useEffect(() => {
    if (!containerRef.current || gameRef.current) return;
    const game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: containerRef.current,
      backgroundColor: "#0b0f14",
      scale: {
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.CENTER_BOTH,
        width: containerRef.current.clientWidth || window.innerWidth,
        height: containerRef.current.clientHeight || window.innerHeight,
      },
      scene: [WorldScene],
    });
    gameRef.current = game;
    // Колбэки — через registry (см. WorldScene.create).
    const events: WorldSceneEvents = {
      onHexSelect: (hex) => setSelected(hex),
      onHexMove: (hex) => void gameStore.moveTo(hex),
    };
    game.registry.set("worldSceneEvents", events);
    game.events.once(Phaser.Core.Events.READY, () => {
      const scene = game.scene.getScene("WorldScene") as WorldScene;
      const snapshot = gameStore.getSnapshot().view;
      if (snapshot) scene.setView(snapshot);
    });
    // Phaser Scale.RESIZE слушает resize окна, но не изменение размера
    // родителя: HUD/таб-бар появляются после старта (issue #7), сжимая
    // контейнер без window-resize. ResizeObserver догоняет размер канваса.
    const container = containerRef.current;
    const observer = new ResizeObserver(() => {
      if (!gameRef.current || !container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      if (w > 0 && h > 0) gameRef.current.scale.setGameSize(w, h);
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      game.destroy(true);
      gameRef.current = null;
    };
  }, []);

  // Проекция с сервера → сцена.
  useEffect(() => {
    if (!view || !gameRef.current) return;
    const scene = gameRef.current.scene.getScene("WorldScene") as WorldScene;
    if (scene.scene.isActive()) scene.setView(view);
  }, [view]);

  // Возврат с другого экрана: канвас был скрыт — пересчитываем размер.
  useEffect(() => {
    if (screen === "map" && gameRef.current) {
      gameRef.current.scale.refresh();
    }
  }, [screen]);

  return (
    <div className="relative flex-1 min-h-0" data-testid="map-screen">
      <div ref={containerRef} className="absolute inset-0" data-testid="map-canvas" />
      {status !== "ready" && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-slate-300 text-sm">
          {status === "error" ? theme.ui["map.error"] : theme.ui["map.loading"]}
        </div>
      )}
      {selected && (
        <div
          className="absolute left-2 bottom-2 rounded-lg bg-slate-900/85 px-3 py-2 text-xs leading-5 border border-slate-700"
          data-testid="hex-info"
        >
          гекс [{selected.q}, {selected.r}] · {selected.terrain} · {selected.fog}
        </div>
      )}

      {/* Инвентарь (issue 5): предметы и экипировка по слотам. */}
      {view && view.inventory.items.length > 0 && (
        <div
          className="absolute right-2 bottom-2 flex flex-col gap-1 rounded-lg bg-slate-900/85 px-3 py-2 text-xs border border-slate-700"
          data-testid="inventory"
        >
          <p className="font-semibold text-slate-300">Инвентарь</p>
          {view.inventory.items.map((id) => {
            const item = itemById(id);
            if (!item) return null;
            if (item.slot === "consumable") {
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => void gameStore.useItem(id)}
                  className="rounded bg-emerald-900/70 px-2 py-1 text-left text-emerald-100 active:bg-emerald-800"
                  data-testid={`item-${id}`}
                >
                  🧪 {item.name} — применить в бою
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
                className="rounded bg-slate-800 px-2 py-1 text-left text-slate-200 active:bg-slate-700"
                data-testid={`item-${id}`}
              >
                {equipped ? "✓ " : ""}
                {item.name} ({SLOT_LABELS[item.slot]}){equipped ? " · снять" : ""}
              </button>
            );
          })}
        </div>
      )}

      {/* Действие на месте (issue 18): событие под ногами / выход из данжа. */}
      {view && (() => {
        const playerEvent = eventAtPlayer(view);
        if (playerEvent) {
          return (
            <button
              type="button"
              className="absolute left-1/2 -translate-x-1/2 bottom-4 rounded-lg bg-amber-600 px-5 py-2.5 text-sm font-medium text-white shadow-lg active:bg-amber-700"
              onClick={() =>
                void (playerEvent.kind === "dungeon"
                  ? gameStore.enterDungeon(playerEvent.id)
                  : gameStore.resolveEvent(playerEvent.id))
              }
              data-testid="event-action"
            >
              {EVENT_ACTION_LABELS[playerEvent.kind]}
            </button>
          );
        }
        if (inDungeon && dungeonRunId) {
          return (
            <button
              type="button"
              className="absolute left-1/2 -translate-x-1/2 bottom-4 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-medium text-white shadow-lg active:bg-sky-800"
              onClick={() => void gameStore.exitDungeon()}
              data-testid="exit-dungeon"
            >
              {theme.ui["action.exit_dungeon"]}
            </button>
          );
        }
        return null;
      })()}
    </div>
  );
}
