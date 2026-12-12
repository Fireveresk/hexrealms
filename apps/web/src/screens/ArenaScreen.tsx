/**
 * Экран PvP-арены (issue #8): подбор дружеского соперника 1v1 по уровню.
 * 15 секунд без пары — предлагаем спарринг с ботом; отмена — из очереди.
 * Найденный бой открывает CombatStarted (экран боя), как обычное событие.
 */
import { useEffect } from "react";
import { levelForExperience } from "@hexrealms/game-domain";
import { gameStore, useGameStore } from "../game/store.js";
import { playSound } from "../audio.js";

/** Сколько ждём пару, прежде чем предложить спарринг с ботом. */
const BOT_OFFER_MS = 15_000;

export function ArenaScreen() {
  const { arena, view, error, connected, leaderboard } = useGameStore();
  const level = view ? levelForExperience(view.experience) : 1;
  const queued = arena.status === "queued";
  const matched = arena.status === "matched";
  const myId = view?.playerId ?? null;
  const myStanding = leaderboard?.find((e) => e.playerId === myId) ?? null;

  // Рейтинг (issue #17): подгружаем таблицу, чтобы показать свой рейтинг.
  useEffect(() => {
    void gameStore.refreshLeaderboard();
  }, []);

  // 15 с в очереди без пары → автоматически спарринг с ботом.
  useEffect(() => {
    if (!queued) return;
    const timer = setTimeout(() => void gameStore.joinArena(true), BOT_OFFER_MS);
    return () => clearTimeout(timer);
  }, [queued]);

  return (
    <div
      className="flex-1 flex flex-col items-center justify-center gap-4 p-4"
      data-testid="arena-screen"
    >
      <h2 className="text-lg font-semibold">Арена · PvP 1v1</h2>
      <p className="text-sm text-slate-400 text-center">
        Рейтинговый бой героев по уровню ({level} ур.). Победа и поражение меняют рейтинг Elo;
        спарринг с ботом — без изменений.
      </p>

      {myStanding && (
        <p className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-sm text-amber-200" data-testid="arena-rating">
          Ваш рейтинг: <span className="font-semibold tabular-nums">{myStanding.rating}</span>
          {" · "}побед {myStanding.pvpWins} · поражений {myStanding.pvpLosses}
        </p>
      )}

      <button
        type="button"
        className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-300 active:bg-slate-700"
        onClick={() => {
          playSound("click");
          void gameStore.openLeaderboard();
        }}
        data-testid="arena-leaderboard"
      >
        Таблица лидеров
      </button>

      {error && (
        <p className="rounded-lg border border-rose-800 bg-rose-950/40 px-3 py-2 text-xs text-rose-300" data-testid="arena-error">
          {error}
        </p>
      )}

      {queued ? (
        <div className="flex flex-col items-center gap-3" data-testid="arena-queued">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-600 border-t-amber-400" />
          <p className="text-sm text-slate-300">Поиск соперника…</p>
          <p className="text-xs text-slate-500">
            Если пары не найдётся за 15 с, начнётся спарринг с ботом.
          </p>
          <button
            type="button"
            className="rounded-lg bg-slate-700 px-4 py-2 text-sm text-slate-200 active:bg-slate-600"
            onClick={() => {
              playSound("click");
              void gameStore.leaveArena();
            }}
            data-testid="arena-cancel"
          >
            Отменить поиск
          </button>
        </div>
      ) : matched ? (
        <div className="flex flex-col items-center gap-3" data-testid="arena-matched">
          <p className="text-sm text-emerald-300">
            Соперник найден: {arena.opponent ?? "подбираем…"}
          </p>
          <p className="text-xs text-slate-500">Открываем бой…</p>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 w-full max-w-xs">
          <button
            type="button"
            disabled={!connected}
            className="w-full rounded-lg bg-amber-600 px-4 py-3 text-sm font-medium text-white active:bg-amber-700 disabled:opacity-40"
            onClick={() => {
              playSound("confirm");
              void gameStore.joinArena(false);
            }}
            data-testid="arena-find"
          >
            Найти соперника
          </button>
          <button
            type="button"
            disabled={!connected}
            className="w-full rounded-lg bg-slate-700 px-4 py-2 text-sm text-slate-200 active:bg-slate-600 disabled:opacity-40"
            onClick={() => {
              playSound("click");
              void gameStore.joinArena(true);
            }}
            data-testid="arena-bot"
          >
            Спарринг с ботом
          </button>
          {!connected && <p className="text-xs text-slate-500">Нет связи с сервером — ждём…</p>}
        </div>
      )}

      <button
        type="button"
        className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-300 active:bg-slate-700"
        onClick={() => gameStore.showMenu()}
        data-testid="arena-back"
      >
        ← В меню
      </button>
    </div>
  );
}
