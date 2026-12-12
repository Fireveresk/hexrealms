/**
 * Дефолтная тема "classic": та же контентная начинка, что была захардкожена
 * в движке до issue 3 (Sprint 2). Меняется packId — меняется контент
 * без правок домена и сервера.
 */
import type { ContentPackManifest } from "../manifest.js";
import type { ThemePack } from "../theme.js";
import { hashContent } from "../hash.js";

export const DEFAULT_PACK_ID = "classic";
export const ENGINE_VERSION = "1.0.0";
export const ENGINE_COMPAT = ">=1.0.0 <2.0.0";

export const defaultTheme: ThemePack = {
  tiles: {
    plains: { color: "#5a8f4d", label: "Равнина" },
    forest: { color: "#2f6b3a", label: "Лес" },
    water: { color: "#2c5f8a", label: "Вода" },
    mountain: { color: "#8a8578", label: "Горы" },
    desert: { color: "#c2a35c", label: "Пустыня" },
  },
  enemyNames: ["Гоблин", "Волк", "Разбойник", "Скелет", "Гарпия"],
  playerName: "Герой",
  ui: {
    "tab.map": "Карта",
    "tab.battle": "Бой",
    "tab.hero": "Герой",
    "hud.online": "онлайн",
    "hud.offline": "оффлайн",
    "map.loading": "загрузка мира…",
    "map.error": "ошибка загрузки мира",
    "action.battle": "Вступить в бой",
    "action.dungeon": "Войти в данж",
    "action.cave": "Исследовать пещеру",
    "action.treasure": "Собрать сокровище",
    "action.chest": "Открыть сундук",
    "action.quest": "Взять задание",
    "action.exit_dungeon": "Выйти из данжа (портал)",
    "battle.state.actor_turn": "ход",
    "battle.state.victory": "победа",
    "battle.state.defeat": "поражение",
    "battle.state.retreat": "отступление",
    "battle.result.victory": "Победа!",
    "battle.result.defeat": "Поражение…",
    "battle.result.retreat": "Вы отступили",
  },
  // Спрайтовые слоты (GH #2): CC0 16x16 (Angais Pixel Art Atlas, см.
  // CREDITS.txt в каталоге спрайтов веб-клиента). Файлы раздаёт
  // веб-клиент из public/, поэтому src — относительно его корня.
  sprites: {
    hero: { type: "image", src: "/sprites/classic/hero.png" },
    "enemy-t1": { type: "image", src: "/sprites/classic/enemy-t1.png" },
    "enemy-t2": { type: "image", src: "/sprites/classic/enemy-t2.png" },
    "enemy-t3": { type: "image", src: "/sprites/classic/enemy-t3.png" },
    // Модельки врагов (issue #16): порядок = enemyNames выше.
    "enemy-0": { type: "image", src: "/sprites/classic/enemy-0.png" },
    "enemy-1": { type: "image", src: "/sprites/classic/enemy-1.png" },
    "enemy-2": { type: "image", src: "/sprites/classic/enemy-2.png" },
    "enemy-3": { type: "image", src: "/sprites/classic/enemy-3.png" },
    "enemy-4": { type: "image", src: "/sprites/classic/enemy-4.png" },
    dungeon: { type: "image", src: "/sprites/classic/dungeon.png" },
    treasure: { type: "image", src: "/sprites/classic/treasure.png" },
    chest: { type: "image", src: "/sprites/classic/chest.png" },
    quest: { type: "image", src: "/sprites/classic/quest.png" },
  },
};

/** Манифест дефолтного пака; хеши считаются от фактических данных. */
export function defaultManifest(): ContentPackManifest {
  return {
    packId: DEFAULT_PACK_ID,
    type: "theme",
    schemaVersion: 1,
    engineCompat: ENGINE_COMPAT,
    assets: [
      { id: "tiles", kind: "tile-style", hash: hashContent(defaultTheme.tiles) },
      { id: "enemy-names", kind: "enemy-name", hash: hashContent(defaultTheme.enemyNames) },
      { id: "player-name", kind: "enemy-name", hash: hashContent(defaultTheme.playerName) },
      { id: "ui", kind: "ui-string", hash: hashContent(defaultTheme.ui) },
      { id: "sprites", kind: "sprite-map", hash: hashContent(defaultTheme.sprites) },
    ],
  };
}
