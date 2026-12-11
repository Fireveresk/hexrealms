/**
 * Меню режимов (issue #7): одиночная игра / сетевой / кампания.
 * Сетевой и кампания — заглушки Sprint 4 (issues #8/#12) с заметкой.
 */
import { gameStore, useGameStore } from "../game/store.js";
import { getSavedWorldId } from "../api/client.js";

export function MenuScreen() {
  const { notice } = useGameStore();
  const hasSaved = getSavedWorldId() !== null;

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6" data-testid="menu-screen">
      <h2 className="mb-2 text-xl font-bold text-amber-300">Режим игры</h2>

      {hasSaved && (
        <button
          type="button"
          onClick={() => void gameStore.resumeSaved()}
          className="w-full max-w-xs rounded bg-amber-500/90 px-4 py-3 text-sm font-semibold text-slate-950 active:bg-amber-400"
          data-testid="menu-continue"
        >
          Продолжить
        </button>
      )}
      <button
        type="button"
        onClick={() => gameStore.selectMode("single")}
        className="w-full max-w-xs rounded bg-slate-800 border border-slate-700 px-4 py-3 text-sm font-medium text-slate-100 active:bg-slate-700"
        data-testid="menu-single"
      >
        Одиночная игра
      </button>
      <button
        type="button"
        onClick={() => gameStore.selectMode("network")}
        className="w-full max-w-xs rounded bg-slate-800 border border-slate-700 px-4 py-3 text-sm font-medium text-slate-100 active:bg-slate-700"
        data-testid="menu-network"
      >
        Сетевая игра
      </button>
      <button
        type="button"
        onClick={() => gameStore.selectMode("campaign")}
        className="w-full max-w-xs rounded bg-slate-800 border border-slate-700 px-4 py-3 text-sm font-medium text-slate-100 active:bg-slate-700"
        data-testid="menu-campaign"
      >
        Кампания
      </button>

      {notice && (
        <p className="mt-1 max-w-xs text-center text-xs text-slate-400" data-testid="menu-notice">
          {notice}
        </p>
      )}

      <button
        type="button"
        onClick={() => gameStore.logout()}
        className="mt-4 text-xs text-slate-500 underline"
        data-testid="menu-logout"
      >
        Выйти из аккаунта
      </button>
    </div>
  );
}
