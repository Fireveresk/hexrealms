/**
 * Экран выбора мира (issue #7): список миров игрока (GET /v1/worlds/mine)
 * + создание нового (три размера). Вход — selectWorld.
 */
import { gameStore, useGameStore } from "../game/store.js";

const SIZE_LABEL: Record<string, string> = { small: "малый", medium: "средний", large: "большой" };

export function WorldsScreen() {
  const { worlds, error } = useGameStore();

  return (
    <div className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-6 py-6" data-testid="worlds-screen">
      <h2 className="text-xl font-bold text-amber-300">Выбор мира</h2>

      <div className="flex w-full max-w-sm flex-col gap-2">
        {(worlds ?? []).map((w) => (
          <button
            key={w.worldId}
            type="button"
            onClick={() => void gameStore.selectWorld(w.worldId)}
            className="flex items-center justify-between rounded bg-slate-900/70 border border-slate-800 px-3 py-2 text-left text-sm active:bg-slate-800"
            data-testid={`world-${w.worldId}`}
          >
            <span>
              {SIZE_LABEL[w.size] ?? w.size} мир
              <span className="ml-2 text-xs text-slate-500">{w.seed}</span>
            </span>
            <span className="text-amber-300">играть →</span>
          </button>
        ))}
        {worlds !== null && worlds.length === 0 && (
          <p className="text-center text-xs text-slate-500">Миров пока нет — создайте первый:</p>
        )}
      </div>

      <div className="mt-2 flex w-full max-w-sm gap-2">
        {(["small", "medium", "large"] as const).map((size) => (
          <button
            key={size}
            type="button"
            onClick={() => void gameStore.createWorldFlow(size)}
            className="flex-1 rounded bg-slate-800 border border-slate-700 px-2 py-2 text-xs font-medium text-slate-100 active:bg-slate-700"
            data-testid={`world-new-${size}`}
          >
            Новый {SIZE_LABEL[size]}
          </button>
        ))}
      </div>

      {error && <p className="text-xs text-rose-300">{error}</p>}

      <button
        type="button"
        onClick={() => gameStore.showMenu()}
        className="mt-2 text-xs text-slate-500 underline"
        data-testid="worlds-back"
      >
        ← назад в меню
      </button>
    </div>
  );
}
