/**
 * Сцена мира (issue 17): рендерит серверную проекцию WorldView.
 * Fog: visible — полный цвет, explored — приглушённый, unknown не приходит.
 * Ввод (клик по соседним, подсветка ходов) — issue 18; здесь — выбор гекса.
 */
import Phaser from "phaser";
import { hexKey, type Terrain } from "@hexrealms/game-domain";
import type { WorldEventKind, WorldView } from "@hexrealms/game-contracts";
import { hexToInt, type SpriteSlot } from "@hexrealms/game-content";
import { legalMoveTargets } from "../game/moves.js";
import { theme } from "../content.js";
import { getContentSprite, spriteTextureKey } from "../content-sprites.js";

// Стили тайлов — из активного контент-пака (issue 3).
const TERRAIN_COLORS = Object.fromEntries(
  Object.entries(theme.tiles).map(([terrain, style]) => [terrain, hexToInt(style.color)]),
) as Record<Terrain, number>;

const HEX_SIZE = 22; // внешний радиус pointy-top
const SQRT3 = Math.sqrt(3);

/** Маркеры событий → слоты спрайтов темы (GH #2). Бой без слота:
 *  остаётся жёлтым кругом (враг не «стоит» на карте). */
const EVENT_SPRITE_SLOT: Partial<Record<WorldEventKind, SpriteSlot>> = {
  dungeon: "dungeon",
  cave: "dungeon",
  treasure: "treasure",
  chest: "chest",
  quest: "quest",
};

/** Масштаб 16px-спрайта внутри гекса (HEX_SIZE 22). */
const SPRITE_SCALE = 1.6;

/** Спрайт слота как Phaser-объект; null — рисовать полигонный фолбэк. */
function addSlotImage(
  scene: Phaser.Scene,
  slot: SpriteSlot,
  x: number,
  y: number,
): Phaser.GameObjects.Image | null {
  const img = getContentSprite(slot);
  if (!img) return null;
  const key = spriteTextureKey(slot);
  if (!scene.textures.exists(key)) scene.textures.addImage(key, img);
  return scene.add.image(x, y, key).setScale(SPRITE_SCALE);
}

/** Пиксельные координаты центра гекса (pointy-top layout). */
function hexToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: HEX_SIZE * SQRT3 * (q + r / 2),
    y: HEX_SIZE * 1.5 * r,
  };
}

function hexCorners(): number[] {
  const points: number[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    points.push(HEX_SIZE * Math.cos(angle), HEX_SIZE * Math.sin(angle));
  }
  return points;
}

export interface WorldSceneEvents {
  /** Клик по гексу без действия — инфо-выбор. */
  onHexSelect?: (hex: { q: number; r: number; terrain: Terrain; fog: string }) => void;
  /** Клик по доступному для хода гексу (issue 18). */
  onHexMove?: (hex: { q: number; r: number }) => void;
}

export class WorldScene extends Phaser.Scene {
  private view: WorldView | null = null;
  private hexLayer: Phaser.GameObjects.Layer | null = null;
  private markerLayer: Phaser.GameObjects.Layer | null = null;
  private selectedRing: Phaser.GameObjects.Arc | null = null;
  private eventsRef: WorldSceneEvents = {};
  private centeredOnPlayer = false;

  constructor() {
    super("WorldScene");
  }

  create(): void {
    // Колбэки React передаём через registry: доступен сразу после создания
    // Phaser.Game, в отличие от init-data (системный init(undefined)
    // перезаписал бы ручной вызов).
    this.eventsRef = this.registry.get("worldSceneEvents") ?? {};
    this.hexLayer = this.add.layer();
    this.markerLayer = this.add.layer();
    this.setupCamera();
    if (this.view) this.renderView(this.view);
  }

  /** Вызывается из React при обновлении проекции. */
  setView(view: WorldView): void {
    this.view = view;
    if (this.hexLayer) this.renderView(view);
  }

  private renderView(view: WorldView): void {
    this.hexLayer?.removeAll(true);
    this.markerLayer?.removeAll(true);
    this.selectedRing = null;
    const polygonPoints = hexCorners();
    const moveTargets = new Set(
      legalMoveTargets(view).map((h) => `${h.q},${h.r}`),
    );

    for (const hex of view.hexes) {
      const { x, y } = hexToPixel(hex.q, hex.r);
      // terrain опционален в контракте (unknown-гексы); сервер шлёт его
      // для explored/visible, но тип требует fallback.
      const color = TERRAIN_COLORS[hex.terrain ?? "plains"];
      const poly = this.add
        .polygon(x, y, polygonPoints, color)
        .setStrokeStyle(1, 0x0b0f14, 0.6)
        .setAlpha(hex.fog === "visible" ? 1 : 0.45);
      poly.setData("q", hex.q);
      poly.setData("r", hex.r);
      poly.setData("terrain", hex.terrain);
      poly.setData("fog", hex.fog);
      const isMoveTarget = moveTargets.has(`${hex.q},${hex.r}`);
      poly.setData("moveTarget", isMoveTarget);
      poly.setInteractive({
        hitArea: new Phaser.Geom.Polygon(polygonPoints),
        hitAreaCallback: Phaser.Geom.Polygon.Contains,
        useHandCursor: true,
      });
      this.hexLayer!.add(poly);

      // Индикация доступного хода (issue 18): тонкое светлое кольцо.
      if (isMoveTarget) {
        const ring = this.add
          .circle(x, y, HEX_SIZE - 4)
          .setStrokeStyle(2, 0xffffff, 0.55)
          .setFillStyle(0xffffff, 0.12);
        this.markerLayer!.add(ring);
      }

      // Маркер события (сервер отдаёт только visible): спрайт слота из
      // темы (GH #2), при его отсутствии — жёлтый круг как раньше.
      if (hex.event) {
        const slot = EVENT_SPRITE_SLOT[hex.event.kind];
        const sprite = slot ? addSlotImage(this, slot, x, y - 2) : null;
        if (sprite) {
          this.markerLayer!.add(sprite);
        } else {
          const marker = this.add
            .circle(x, y, 5, 0xffd75e)
            .setStrokeStyle(1, 0x101418);
          this.markerLayer!.add(marker);
        }
      }
    }

    // Маркер игрока: спрайт героя темы, иначе белый круг с обводкой.
    const p = hexToPixel(view.playerPosition.q, view.playerPosition.r);
    const hero = addSlotImage(this, "hero", p.x, p.y - 2);
    if (hero) {
      this.markerLayer!.add(hero);
      const halo = this.add.circle(p.x, p.y, 10).setStrokeStyle(2, 0x2f81f7, 0.9);
      this.markerLayer!.add(halo);
    } else {
      const player = this.add.circle(p.x, p.y, 7, 0xffffff).setStrokeStyle(2, 0x2f81f7);
      this.markerLayer!.add(player);
    }

    // Центрируем камеру на игроке при первом рендере.
    if (!this.centeredOnPlayer) {
      this.centeredOnPlayer = true;
      this.cameras.main.centerOn(p.x, p.y);
    }
  }

  private setupCamera(): void {
    const cam = this.cameras.main;
    cam.setZoom(1);
    this.input.on(
      "wheel",
      (_p: Phaser.Input.Pointer, _o: unknown[], _dx: number, dy: number) => {
        cam.setZoom(Phaser.Math.Clamp(cam.zoom * (dy > 0 ? 0.9 : 1.1), 0.4, 3));
      },
    );

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
      dragging = true;
      lastX = p.x;
      lastY = p.y;
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      if (!dragging) return;
      cam.scrollX -= (p.x - lastX) / cam.zoom;
      cam.scrollY -= (p.y - lastY) / cam.zoom;
      lastX = p.x;
      lastY = p.y;
    });
    this.input.on("pointerup", () => {
      dragging = false;
    });

    // Тап/клик по гексу: доступный ход — ходим сразу, иначе — инфо-выбор.
    this.input.on(
      "gameobjectdown",
      (_p: Phaser.Input.Pointer, obj: Phaser.GameObjects.Polygon) => {
        const q = obj.getData("q") as number;
        const r = obj.getData("r") as number;
        if (this.selectedRing) this.selectedRing.destroy();
        this.selectedRing = this.add
          .circle(obj.x, obj.y, HEX_SIZE - 2)
          .setStrokeStyle(2, 0xffffff, 0.9)
          .setFillStyle();
        if (obj.getData("moveTarget") === true) {
          this.eventsRef.onHexMove?.({ q, r });
          return;
        }
        this.eventsRef.onHexSelect?.({
          q,
          r,
          terrain: obj.getData("terrain") as Terrain,
          fog: obj.getData("fog") as string,
        });
        console.log(`[world] tap ${hexKey({ q, r })}`);
      },
    );
  }
}
