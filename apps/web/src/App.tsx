/**
 * Оболочка приложения (issue 17): HUD сверху, экраны по центру,
 * таб-бар снизу; мобильная раскладка на весь viewport.
 * Экраны живут оба (keep-alive): Phaser-игра создаётся один раз,
 * переключение — visibility, чтобы не пересоздавать канвас.
 */
import { useEffect } from "react";
import { gameStore, useGameStore } from "./game/store.js";
import { Hud } from "./ui/Hud.js";
import { TabBar } from "./ui/TabBar.js";
import { MapScreen } from "./screens/MapScreen.js";
import { BattleScreen } from "./screens/BattleScreen.js";
import { HeroScreen } from "./screens/HeroScreen.js";
import { AuthScreen } from "./screens/AuthScreen.js";
import { MenuScreen } from "./screens/MenuScreen.js";
import { WorldsScreen } from "./screens/WorldsScreen.js";
import { ArenaScreen } from "./screens/ArenaScreen.js";
import { LeaderboardScreen } from "./screens/LeaderboardScreen.js";

export function App() {
  const { screen, error, status } = useGameStore();

  useEffect(() => {
    void gameStore.init();
    return () => gameStore.dispose();
  }, []);

  // До входа в игру (auth/menu/worlds) HUD и таб-бар не нужны (issue #7).
  const inGame = screen === "map" || screen === "battle" || screen === "hero";

  return (
    <div className="app-shell">
      {inGame && <Hud />}
      <main className="flex-1 min-h-0 relative overflow-hidden">
        {!inGame && (
          <div className="absolute inset-0 flex flex-col overflow-y-auto">
            {screen === "auth" && <AuthScreen />}
            {screen === "menu" && <MenuScreen />}
            {screen === "worlds" && <WorldsScreen />}
            {screen === "arena" && <ArenaScreen />}
            {screen === "leaderboard" && <LeaderboardScreen />}
          </div>
        )}
        <div
          className={`absolute inset-0 flex flex-col ${
            screen === "map" ? "" : "invisible pointer-events-none"
          }`}
        >
          <MapScreen />
        </div>
        <div
          className={`absolute inset-0 flex flex-col ${
            screen === "battle" ? "" : "invisible pointer-events-none"
          }`}
        >
          <BattleScreen />
        </div>
        <div
          className={`absolute inset-0 flex flex-col ${
            screen === "hero" ? "" : "invisible pointer-events-none"
          }`}
        >
          <HeroScreen />
        </div>
      </main>
      {error && (
        <div
          className="flex items-center justify-between gap-3 bg-rose-950/90 px-3 py-2 text-xs text-rose-200 border-t border-rose-900"
          role="alert"
          data-testid="error-banner"
        >
          <span>{error}</span>
          <button type="button" className="underline" onClick={() => gameStore.clearError()}>
            закрыть
          </button>
        </div>
      )}
      {status === "ready" && inGame && <TabBar />}
    </div>
  );
}
