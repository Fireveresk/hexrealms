/**
 * Слои аватара игрока (issue #13, фаза облагораживания): базовое тело —
 * нагой торс с набедренной повязкой; поверх наложены оверлеи экипированных
 * слотов (16x16, пиксель в пиксель). Без оружия — камень в руке (MVP).
 * Общий хелпер экранов боя, героя и карты (Phaser-композит).
 */
import { themeSprite, type ThemePack } from "@hexrealms/game-content";

/** Экипировка, влияющая на спрайт (все 9 слотов issue 5). */
export interface AvatarEquipment {
  weapon: string | null;
  shield: string | null;
  helmet: string | null;
  armor: string | null;
  hands: string | null;
  legs: string | null;
  belt: string | null;
  amulet: string | null;
  earrings: string | null;
}

/** Порядок наложения оверлеев: от тела к верхним деталям. */
const OVERLAY_ORDER: (keyof AvatarEquipment)[] = [
  "legs",
  "armor",
  "belt",
  "amulet",
  "shield",
  "hands",
  "helmet",
  "earrings",
];

/**
 * Слои аватара игрока (URL от меньшего к большему); null — у темы нет
 * базового спрайта героя. Оружие всегда: меч при экипировке, иначе камень.
 */
export function playerAvatarLayers(
  themePack: ThemePack,
  equipment: AvatarEquipment,
): string[] | null {
  const base = themeSprite(themePack, "hero");
  if (!base || base.type !== "image") return null;
  const dir = base.src.slice(0, base.src.lastIndexOf("/") + 1);
  const layers = [base.src];
  layers.push(dir + (equipment.weapon ? "hero-weapon-sword.png" : "hero-weapon-stone.png"));
  for (const slot of OVERLAY_ORDER) {
    if (equipment[slot]) layers.push(dir + `hero-${slot}.png`);
  }
  return layers;
}
