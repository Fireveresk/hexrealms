/**
 * Загрузчик спрайтов темы (GH #2): поднимает растровые слоты активного
 * пака в HTMLImageElement до первого рендера. Ошибка загрузки слота —
 * null-фолбэк: место рисования отвечает полигонным маркером как раньше.
 */
import type { SpriteSlot } from "@hexrealms/game-content";
import { theme } from "./content.js";

const cache = new Map<SpriteSlot, HTMLImageElement>();
let readyPromise: Promise<void> | null = null;

/** Загружает image-слоты темы (идемпотентно). svg-слоты здесь не нужны:
 *  React вставляет их инлайном, Phaser в дефолтном паке не использует. */
export function loadContentSprites(): Promise<void> {
  if (readyPromise) return readyPromise;
  const jobs: Promise<void>[] = [];
  for (const [slot, def] of Object.entries(theme.sprites ?? {})) {
    if (def.type !== "image") continue;
    jobs.push(
      new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          cache.set(slot as SpriteSlot, img);
          resolve();
        };
        img.onerror = () => {
          console.warn(`[content] спрайт "${slot}" не загрузился (${def.src}) — фолбэк`);
          resolve();
        };
        img.src = def.src;
      }),
    );
  }
  readyPromise = Promise.all(jobs).then(() => undefined);
  return readyPromise;
}

/** Загруженный спрайт слота; null — рисовать полигонный фолбэк. */
export function getContentSprite(slot: SpriteSlot): HTMLImageElement | null {
  return cache.get(slot) ?? null;
}

/** Ключ текстуры Phaser для слота (текстуру регистрирует WorldScene). */
export function spriteTextureKey(slot: SpriteSlot): string {
  return `content-sprite:${slot}`;
}
