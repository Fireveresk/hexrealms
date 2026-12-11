/**
 * Нижняя навигация (issue 17): мобильная раскладка, переключение экранов.
 */
import { gameStore, useGameStore, type Screen } from "../game/store.js";
import { theme } from "../content.js";
import { playSound } from "../audio.js";

const TABS: Array<{ id: Screen; label: string }> = [
  { id: "map", label: theme.ui["tab.map"]! },
  { id: "battle", label: theme.ui["tab.battle"]! },
  { id: "hero", label: theme.ui["tab.hero"]! },
];

export function TabBar() {
  const { screen, combat } = useGameStore();

  return (
    <nav
      className="grid grid-cols-4 border-t border-slate-800 bg-slate-950/90 pb-[env(safe-area-inset-bottom)]"
      data-testid="tabbar"
    >
      <button
        type="button"
        onClick={() => {
          playSound("click");
          gameStore.showMenu();
        }}
        className={`py-3 text-sm font-medium ${screen === "menu" ? "text-amber-300" : "text-slate-400"}`}
        data-testid="tab-menu"
      >
        Меню
      </button>
      {TABS.map((tab) => {
        const active = screen === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              playSound("click");
              gameStore.setScreen(tab.id);
            }}
            className={`relative py-3 text-sm font-medium ${
              active ? "text-amber-300" : "text-slate-400"
            }`}
            data-testid={`tab-${tab.id}`}
          >
            {tab.label}
            {tab.id === "battle" && combat && (
              <span className="absolute top-1.5 right-[calc(50%-1.75rem)] h-2 w-2 rounded-full bg-rose-500" />
            )}
          </button>
        );
      })}
    </nav>
  );
}
