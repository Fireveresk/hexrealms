/**
 * HUD (issue 17): золото, опыт, уровень, позиция, индикатор соединения.
 * GH #6: mute-переключатель звука — состояние из SoundManager (вне стора,
 * буферы/контекст не должны дёргать рендер).
 */
import { useSyncExternalStore } from "react";
import { levelForExperience } from "@hexrealms/game-domain";
import { useGameStore } from "../game/store.js";
import { theme } from "../content.js";
import { playSound, sounds } from "../audio.js";

export function Hud() {
  const { view, connected } = useGameStore();
  const level = view ? levelForExperience(view.experience) : 1;
  const muted = useSyncExternalStore(
    (cb) => sounds.subscribe(cb),
    () => sounds.isMuted(),
    () => sounds.isMuted(),
  );

  return (
    <header
      className="flex items-center gap-3 px-3 py-2 border-b border-slate-800 bg-slate-950/80 text-sm"
      data-testid="hud"
    >
      <span className="font-semibold tracking-wide">HEXREALMS</span>
      <span className="tabular-nums text-amber-300" data-testid="hud-gold">
        ◈ {view?.gold ?? 0}
      </span>
      <span className="tabular-nums text-emerald-300" data-testid="hud-exp">
        XP {view?.experience ?? 0} · ур. {level}
        {view && view.hero.perks.length > 0 && (
          <span className="text-violet-300" data-testid="hud-perks">
            {" "}
            ★{view.hero.perks.length}
          </span>
        )}
      </span>
      {view && (
        <span className="tabular-nums text-slate-400 text-xs" data-testid="hud-position">
          [{view.playerPosition.q}, {view.playerPosition.r}]
        </span>
      )}
      {view?.campaign && (
        <span
          className="text-xs text-sky-300"
          title={
            view.campaign.completed
              ? "Цепочка заданий кампании пройдена целиком"
              : (view.campaign.active?.description ?? "")
          }
          data-testid="quest-tracker"
        >
          {view.campaign.completed
            ? `🏆 Кампания пройдена (${view.campaign.done}/${view.campaign.total})`
            : view.campaign.active
              ? `${view.campaign.active.title}: ${view.campaign.active.progress}/${view.campaign.active.target}`
              : null}
        </span>
      )}
      <button
        type="button"
        onClick={() => {
          sounds.toggleMuted();
          // Обратная связь: при снятии мьюта сразу слышен клик.
          if (!sounds.isMuted()) playSound("click");
        }}
        aria-pressed={muted}
        aria-label={muted ? "Включить звук" : "Выключить звук"}
        title={muted ? "Включить звук" : "Выключить звук"}
        className="ml-auto rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-300 active:bg-slate-800"
        data-testid="mute-toggle"
      >
        {muted ? "🔇" : "🔊"}
      </button>
      <span className="flex items-center gap-1.5 text-xs text-slate-400">
        <span
          className={`inline-block h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-slate-600"}`}
          data-testid="connection-dot"
        />
        {connected ? theme.ui["hud.online"] : theme.ui["hud.offline"]}
      </span>
    </header>
  );
}
