/**
 * Таблица лидеров PvP-рейтинга (issue #17): открытая репутация — эндпоинт
 * без авторизации. Своя строка подсвечивается (свой playerId из проекции).
 */
import { useEffect } from "react";
import { gameStore, useGameStore } from "../game/store.js";
import { playSound } from "../audio.js";

export function LeaderboardScreen() {
  const { leaderboard, view, error } = useGameStore();
  const myId = view?.playerId ?? null;

  // Свежие данные при входе: рейтинг мог измениться после поединков.
  useEffect(() => {
    void gameStore.refreshLeaderboard();
  }, []);

  return (
    <div
      className="flex-1 flex flex-col items-center gap-4 p-4 overflow-y-auto"
      data-testid="leaderboard-screen"
    >
      <h2 className="text-lg font-semibold">Таблица лидеров · PvP-рейтинг</h2>

      {error && (
        <p className="rounded-lg border border-rose-800 bg-rose-950/40 px-3 py-2 text-xs text-rose-300" data-testid="leaderboard-error">
          {error}
        </p>
      )}

      {!leaderboard ? (
        <div className="flex items-center gap-3 text-sm text-slate-400" data-testid="leaderboard-loading">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-amber-400" />
          Загружаем…
        </div>
      ) : leaderboard.length === 0 ? (
        <p className="text-sm text-slate-400" data-testid="leaderboard-empty">
          Пока нет завершённых поединков — станьте первым!
        </p>
      ) : (
        <table className="w-full max-w-lg text-sm" data-testid="leaderboard-table">
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="px-2 py-1 font-medium">#</th>
              <th className="px-2 py-1 font-medium">Герой</th>
              <th className="px-2 py-1 font-medium text-right">Рейтинг</th>
              <th className="px-2 py-1 font-medium text-right">В</th>
              <th className="px-2 py-1 font-medium text-right">П</th>
            </tr>
          </thead>
          <tbody>
            {leaderboard.map((entry, i) => (
              <tr
                key={entry.playerId}
                className={`border-t border-slate-800 ${
                  entry.playerId === myId ? "bg-amber-950/30 text-amber-200" : "text-slate-300"
                }`}
                data-testid={`leaderboard-row-${i + 1}`}
              >
                <td className="px-2 py-1.5 tabular-nums">{i + 1}</td>
                <td className="px-2 py-1.5">
                  {entry.name}
                  {entry.playerId === myId ? " (вы)" : ""}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums font-medium">{entry.rating}</td>
                <td className="px-2 py-1.5 text-right tabular-nums text-emerald-400">{entry.pvpWins}</td>
                <td className="px-2 py-1.5 text-right tabular-nums text-rose-400">{entry.pvpLosses}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <button
        type="button"
        className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-300 active:bg-slate-700"
        onClick={() => {
          playSound("click");
          gameStore.setScreen("arena");
        }}
        data-testid="leaderboard-back"
      >
        ← К арене
      </button>
    </div>
  );
}
