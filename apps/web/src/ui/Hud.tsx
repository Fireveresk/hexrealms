/**
 * HUD (issue 17): золото, опыт, уровень, позиция, индикатор соединения.
 */
import { levelForExperience } from "@hexrealms/game-domain";
import { useGameStore } from "../game/store.js";
import { theme } from "../content.js";

export function Hud() {
  const { view, connected } = useGameStore();
  const level = view ? levelForExperience(view.experience) : 1;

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
      <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-400">
        <span
          className={`inline-block h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-slate-600"}`}
          data-testid="connection-dot"
        />
        {connected ? theme.ui["hud.online"] : theme.ui["hud.offline"]}
      </span>
    </header>
  );
}
