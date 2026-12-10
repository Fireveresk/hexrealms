/**
 * Доступные ходы из проекции мира (issue 18).
 * Сервер авторитетен и всё равно валидирует; это — клиентская подсветка.
 */
import { neighborsOf, type AxialCoord } from "@hexrealms/game-domain";
import type { WorldEventKind, WorldView } from "@hexrealms/game-contracts";

/**
 * Соседние проходимые гексы в зоне видимости.
 * Только fog === "visible": ходить вслепую нельзя.
 */
export function legalMoveTargets(view: WorldView): AxialCoord[] {
  const byKey = new Map(view.hexes.map((h) => [`${h.q},${h.r}`, h]));
  return neighborsOf(view.playerPosition).filter((n) => {
    const hex = byKey.get(`${n.q},${n.r}`);
    return hex !== undefined && hex.fog === "visible" && hex.passable;
  });
}

/** Событие на гексе, где стоит игрок (для панели действия на месте). */
export function eventAtPlayer(view: WorldView): { id: string; kind: WorldEventKind } | null {
  const current = view.hexes.find(
    (h) => h.q === view.playerPosition.q && h.r === view.playerPosition.r,
  );
  return current?.event ? { id: current.event.id, kind: current.event.kind } : null;
}
