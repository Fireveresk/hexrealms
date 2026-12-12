/**
 * Загрузчик спрайтов темы (GH #2): поднимает растровые слоты активного
 * пака в HTMLImageElement до первого рендера. Ошибка загрузки слота —
 * null-фолбэк: место рисования отвечает полигонным маркером как раньше.
 */
import type { SpriteSlot } from "@hexrealms/game-content";
import { theme } from "./content.js";

const cache = new Map<SpriteSlot, HTMLImageElement>();
/** Кэш произвольных спрайтов по URL (оверлеи аватара, issue #13). */
const urlCache = new Map<string, HTMLImageElement>();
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
  readyPromise = Promise.all(jobs).then(() => {
    // Оверлеи экипировки аватара (issue #13): те же 16x16-файлы рядом с hero.
    // Базовый спрайт героя дублируем в urlCache — композит берёт слои оттуда.
    const heroSrc = theme.sprites?.hero;
    if (heroSrc?.type !== "image") return;
    const heroImg = cache.get("hero" as SpriteSlot);
    if (heroImg) urlCache.set(heroSrc.src, heroImg);
    const dir = heroSrc.src.slice(0, heroSrc.src.lastIndexOf("/") + 1);
    const overlays = [
      "hero-weapon-stone.png",
      "hero-weapon-sword.png",
      "hero-armor.png",
      "hero-helmet.png",
      "hero-shield.png",
      "hero-hands.png",
      "hero-legs.png",
      "hero-belt.png",
      "hero-amulet.png",
      "hero-earrings.png",
    ];
    return Promise.all(
      overlays.map(
        (name) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => {
              urlCache.set(dir + name, img);
              resolve();
            };
            img.onerror = () => resolve();
            img.src = dir + name;
          }),
      ),
    ).then(() => undefined);
  });
  return readyPromise;
}

/** Загруженный спрайт слота; null — рисовать полигонный фолбэк. */
export function getContentSprite(slot: SpriteSlot): HTMLImageElement | null {
  return cache.get(slot) ?? null;
}

/** Спрайт произвольного URL (оверлеи аватара); null — ещё не загружен. */
export function getSpriteByUrl(src: string): HTMLImageElement | null {
  return urlCache.get(src) ?? null;
}

/** Ключ текстуры Phaser для слота (текстуру регистрирует WorldScene). */
export function spriteTextureKey(slot: SpriteSlot): string {
  return `content-sprite:${slot}`;
}
