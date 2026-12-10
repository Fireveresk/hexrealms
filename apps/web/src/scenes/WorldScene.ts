import Phaser from "phaser";
import {
  WORLD_GEN_VERSION,
  generateWorld,
  hexKey,
  type Terrain,
  type WorldMap,
} from "@hexrealms/game-domain";
import { setHud } from "../main.js";

const SEED = "spike-seed-42";

const TERRAIN_COLORS: Record<Terrain, number> = {
  plains: 0x5a8f4d,
  forest: 0x2f6b3a,
  water: 0x2c5f8a,
  mountain: 0x8a8578,
  desert: 0xc2a35c,
};

const HEX_SIZE = 22; // внешний радиус pointy-top
const SQRT3 = Math.sqrt(3);

/** Пиксельные координаты центра гекса (pointy-top layout). */
function hexToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: HEX_SIZE * SQRT3 * (q + r / 2),
    y: HEX_SIZE * 1.5 * r,
  };
}

/** Углы pointy-top шестиугольника. */
function hexCorners(): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    points.push({
      x: HEX_SIZE * Math.cos(angle),
      y: HEX_SIZE * Math.sin(angle),
    });
  }
  return points;
}

export class WorldScene extends Phaser.Scene {
  private world!: WorldMap;
  private hexLayer!: Phaser.GameObjects.Layer;
  private selectedRing: Phaser.GameObjects.Arc | null = null;

  constructor() {
    super("WorldScene");
  }

  create(): void {
    this.world = generateWorld(SEED, { size: "small" });
    this.hexLayer = this.add.layer();

    const corners = hexCorners();
    const polygonPoints = corners.flatMap((c) => [c.x, c.y]);

    for (const tile of Object.values(this.world.tiles)) {
      const { x, y } = hexToPixel(tile.q, tile.r);
      const poly = this.add
        .polygon(x, y, polygonPoints, TERRAIN_COLORS[tile.terrain])
        .setStrokeStyle(1, 0x0b0f14, 0.6);
      poly.setData("key", hexKey(tile));
      poly.setData("terrain", tile.terrain);
      poly.setData("passable", tile.passable);
      poly.setData("moveCost", tile.moveCost);
      poly.setInteractive({
        hitArea: new Phaser.Geom.Polygon(polygonPoints),
        hitAreaCallback: Phaser.Geom.Polygon.Contains,
        useHandCursor: true,
      });
      this.hexLayer.add(poly);
    }

    // События мира — маркеры поверх гексов.
    for (const ev of this.world.events) {
      const { x, y } = hexToPixel(ev.q, ev.r);
      this.add.circle(x, y, 5, 0xffd75e).setStrokeStyle(1, 0x101418);
    }

    // Спавн.
    const sp = hexToPixel(this.world.spawn.q, this.world.spawn.r);
    this.add.circle(sp.x, sp.y, 7, 0xffffff).setStrokeStyle(2, 0x2f81f7);

    // Камера: центр мира + pan/zoom.
    const cam = this.cameras.main;
    cam.centerOn(sp.x, sp.y);
    cam.setZoom(1);
    this.input.on(
      "wheel",
      (
        _pointer: Phaser.Input.Pointer,
        _objs: unknown[],
        _dx: number,
        dy: number,
      ) => {
        cam.setZoom(Phaser.Math.Clamp(cam.zoom * (dy > 0 ? 0.9 : 1.1), 0.4, 3));
      },
    );

    // Pan перетаскиванием (мышь и touch — единый pointer API Phaser).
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

    // Тап/клик по гексу.
    this.input.on(
      "gameobjectdown",
      (
        _pointer: Phaser.Input.Pointer,
        obj: Phaser.GameObjects.Polygon,
      ) => {
        if (this.selectedRing) this.selectedRing.destroy();
        this.selectedRing = this.add
          .circle(obj.x, obj.y, HEX_SIZE - 2)
          .setStrokeStyle(2, 0xffffff, 0.9)
          .setFillStyle();
        const key = obj.getData("key") as string;
        const terrain = obj.getData("terrain") as Terrain;
        const passable = obj.getData("passable") as boolean;
        const moveCost = obj.getData("moveCost") as number;
        setHud(
          `HEXREALMS spike\n` +
            `seed: ${SEED} (gen v${WORLD_GEN_VERSION})\n` +
            `гекс: ${key}  местность: ${terrain}\n` +
            `проходим: ${passable ? "да" : "нет"}  цена: ${moveCost}`,
        );
        console.log(`[spike] tap ${key} ${terrain}`);
      },
    );

    // Resize: Phaser.Scale.RESIZE сам меняет размер канваса; здесь только
    // отметка для проверки.
    this.scale.on(Phaser.Scale.Events.RESIZE, (size: Phaser.Structs.Size) => {
      console.log(`[spike] resize ${size.width}x${size.height}`);
    });

    const passableCount = Object.values(this.world.tiles).filter(
      (t) => t.passable,
    ).length;
    console.log(
      `[spike] world ready: ${Object.keys(this.world.tiles).length} hexes, ` +
        `${this.world.events.length} events, ${passableCount} passable`,
    );
  }
}
