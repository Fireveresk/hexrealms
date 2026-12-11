/**
 * Слои аватара игрока (правка приёмки MVP): базовое тело + оверлей
 * оружия (камень без оружия / меч при экипировке) + панцирь при броне.
 * Слои 16x16, наложенные пиксель в пиксель; общий хелпер экранов
 * боя и героя.
 */
import { themeSprite, type ThemePack } from "@hexrealms/game-content";

/** Слои аватара игрока; null — у темы нет базового спрайта героя. */
export function playerAvatarLayers(
  themePack: ThemePack,
  equipment: { weapon: string | null; armor: string | null },
): string[] | null {
  const base = themeSprite(themePack, "hero");
  if (!base || base.type !== "image") return null;
  const dir = base.src.slice(0, base.src.lastIndexOf("/") + 1);
  const layers = [base.src];
  layers.push(dir + (equipment.weapon ? "hero-weapon-sword.png" : "hero-weapon-stone.png"));
  if (equipment.armor) layers.push(dir + "hero-armor.png");
  return layers;
}
