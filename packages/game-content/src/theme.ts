/**
 * Тема оформления: стили тайлов, имена врагов, словарь UI.
 * Значения дефолтного пака совпадают с бывшим хардкодом движка.
 */
import { z } from "zod";

/** Тиррейны мировой карты (совпадают с terrain из game-contracts). */
export const TERRAIN_IDS = ["plains", "forest", "water", "mountain", "desert"] as const;
export const TerrainSchema = z.enum(TERRAIN_IDS);
export type TerrainId = z.infer<typeof TerrainSchema>;

export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "цвет вида #rrggbb");

export const TileStyleSchema = z.object({
  /** Заливка гекса (hex-цвет). */
  color: HexColorSchema,
  /** Подпись местности для UI/отладки. */
  label: z.string().min(1),
});
export type TileStyle = z.infer<typeof TileStyleSchema>;

/**
 * Слоты спрайтов (GH #2): фиксированные роли, которые клиент умеет
 * подменять из пакета. Набор частичный — незаданные слоты рисуются
 * полигонным фолбэком как раньше.
 */
export const SPRITE_SLOTS = [
  "hero",
  "enemy-t1",
  "enemy-t2",
  "enemy-t3",
  "dungeon",
  "treasure",
  "chest",
  "quest",
] as const;
export const SpriteSlotSchema = z.enum(SPRITE_SLOTS);
export type SpriteSlot = z.infer<typeof SpriteSlotSchema>;

/** Описание спрайта: встроенный SVG или ссылка на растровый файл. */
export const SpriteDefSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("svg"), svg: z.string().min(1) }),
  z.object({ type: z.literal("image"), src: z.string().min(1) }),
]);
export type SpriteDef = z.infer<typeof SpriteDefSchema>;

/** Мапа слот → описание спрайта (частичная — только заданные слоты). */
export const SpriteMapSchema = z.record(SpriteSlotSchema, SpriteDefSchema);
export type SpriteMap = z.infer<typeof SpriteMapSchema>;

export const ThemePackSchema = z.object({
  tiles: z.record(TerrainSchema, TileStyleSchema),
  enemyNames: z.array(z.string().min(1)).min(3),
  playerName: z.string().min(1),
  /** Словарь UI-строк: ключ "экран.элемент", значение — текст. */
  ui: z.record(z.string().min(1), z.string()),
  /** Спрайтовые слоты (GH #2); без поля — весь визуал полигонный. */
  sprites: SpriteMapSchema.optional(),
});
export type ThemePack = z.infer<typeof ThemePackSchema>;

/** Спрайт слота из темы; undefined — рисовать фолбэк. */
export function themeSprite(theme: ThemePack, slot: SpriteSlot): SpriteDef | undefined {
  return theme.sprites?.[slot];
}

/** Ключи словаря, которые engine и клиент обязаны найти в теме. */
export const REQUIRED_UI_KEYS = [
  "tab.map",
  "tab.battle",
  "tab.hero",
  "hud.online",
  "hud.offline",
  "map.loading",
  "map.error",
  "action.battle",
  "action.dungeon",
  "action.cave",
  "action.treasure",
  "action.chest",
  "action.quest",
  "action.exit_dungeon",
  "battle.state.actor_turn",
  "battle.state.victory",
  "battle.state.defeat",
  "battle.state.retreat",
  "battle.result.victory",
  "battle.result.defeat",
  "battle.result.retreat",
] as const;

/** Валидация темы + обязательных UI-ключей. */
export function parseThemePack(raw: unknown): ThemePack {
  const theme = ThemePackSchema.parse(raw);
  for (const terrain of TERRAIN_IDS) {
    if (!theme.tiles[terrain]) {
      throw new Error(`тема не определяет стиль тирайна "${terrain}"`);
    }
  }
  for (const key of REQUIRED_UI_KEYS) {
    if (!theme.ui[key]) throw new Error(`тема не определяет UI-строку "${key}"`);
  }
  return theme;
}

/** hex-строка "#5a8f4d" → число 0x5a8f4d для Phaser/Canvas. */
export function hexToInt(color: string): number {
  return parseInt(color.slice(1), 16);
}
