/**
 * Экран карты (issue 17): Phaser-канвас внутри React-оболочки.
 * Обновления проекции → scene.setView; выбор гекса → инфо-чип.
 */
import { useEffect, useRef, useState } from "react";
import Phaser from "phaser";
import type { Terrain } from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { WorldScene, type WorldSceneEvents } from "../phaser/WorldScene.js";

interface SelectedHex {
  q: number;
  r: number;
  terrain: Terrain;
  fog: string;
}

export function MapScreen() {
  const { view, status, screen } = useGameStore();
  const containerRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Phaser.Game | null>(null);
  const [selected, setSelected] = useState<SelectedHex | null>(null);

  // Жизненный цикл Phaser-игры: создаём один раз, убиваем на размонтировании.
  useEffect(() => {
    if (!containerRef.current || gameRef.current) return;
    const events: WorldSceneEvents = {
      onHexSelect: (hex) => setSelected(hex),
    };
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
    game.events.once(Phaser.Core.Events.READY, () => {
      const scene = game.scene.getScene("WorldScene") as WorldScene;
      scene.init(events);
      const snapshot = gameStore.getSnapshot().view;
      if (snapshot) scene.setView(snapshot);
    });
    return () => {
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
          {status === "error" ? "ошибка загрузки мира" : "загрузка мира…"}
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
    </div>
  );
}
