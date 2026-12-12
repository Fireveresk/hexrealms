/**
 * Сцена мира (issue 17): рендерит серверную проекцию WorldView.
 * Fog: visible — полный цвет, explored — приглушённый, unknown не приходит.
 * Ввод (клик по соседним, подсветка ходов) — issue 18; здесь — выбор гекса.
 */
import Phaser from "phaser";
import { hexKey, type Terrain } from "@hexrealms/game-domain";
import type { WorldEventKind, WorldView } from "@hexrealms/game-contracts";
import { enemySpriteSlot, hexToInt, type SpriteSlot } from "@hexrealms/game-content";
import { legalMoveTargets } from "../game/moves.js";
import { playerAvatarLayers } from "../game/avatar.js";
import { theme } from "../content.js";
import { getContentSprite, getSpriteByUrl, spriteTextureKey } from "../content-sprites.js";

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

/** «Агро»-события (GH #3): маркер пульсирует, привлекая внимание. */
const PULSING_EVENTS: ReadonlySet<WorldEventKind> = new Set(["battle", "dungeon", "cave"]);

/** Масштаб 16px-спрайта внутри гекса (HEX_SIZE 22). */
const SPRITE_SCALE = 1.6;

/** Длительности анимаций мира (GH #3): движение героя, снятие тумана. */
const HERO_MOVE_MS = 280;
const FOG_FADE_MS = 350;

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
  private selectedRing: Phaser.GameObjects.Arc | Phaser.GameObjects.Polygon | null = null;
  private eventsRef: WorldSceneEvents = {};
  private centeredOnPlayer = false;
  // GH #3: персистентный маркер героя (не пересоздаётся между рендерами —
  // ходит твином, а не «телепортируется»).
  private heroMarker: Phaser.GameObjects.Image | Phaser.GameObjects.Arc | null = null;
  /** Маркеры сопартийцев (issue #10): playerId → спрайт чужого героя. */
  private partyMarkers = new Map<string, Phaser.GameObjects.Image>();
  /** Позиция героя с прошлого рендера: смена — сброс кольца выбора. */
  private lastPlayerPos: { q: number; r: number } | null = null;
  private lastWorldId: string | null = null;
  /** Туман прошлого кадра: key → fog; смена на visible — плавное проявление. */
  private prevFog = new Map<string, string>();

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
    // Scale.RESIZE меняет вьюпорт при появлении/изменении панели: держим
    // героя в центре, а не там, куда дотянулся старый scroll.
    this.scale.on(Phaser.Scale.Events.RESIZE, () => {
      if (this.view && this.centeredOnPlayer) {
        const p = hexToPixel(this.view.playerPosition.q, this.view.playerPosition.r);
        this.cameras.main.centerOn(p.x, p.y);
      }
    });
    if (this.view) this.renderView(this.view);
  }

  /** Вызывается из React при обновлении проекции. */
  setView(view: WorldView): void {
    this.view = view;
    if (this.hexLayer) this.renderView(view);
  }

  private renderView(view: WorldView): void {
    // Твины старых маркеров гасим до уничтожения (иначе утечки твинов).
    if (this.markerLayer) this.tweens.killTweensOf(this.markerLayer.getAll());
    this.hexLayer?.removeAll(true);
    this.markerLayer?.removeAll(true);
    this.clearSelectedRing();
    const polygonPoints = hexCorners();
    const moveTargets = new Set(
      legalMoveTargets(view).map((h) => `${h.q},${h.r}`),
    );
    // Смена мира — телепорт героя допустим; внутри мира — только твин.
    const worldChanged = this.lastWorldId !== view.worldId;
    this.lastWorldId = view.worldId;

    for (const hex of view.hexes) {
      const { x, y } = hexToPixel(hex.q, hex.r);
      // terrain опционален в контракте (unknown-гексы); сервер шлёт его
      // для explored/visible, но тип требует fallback.
      const color = TERRAIN_COLORS[hex.terrain ?? "plains"];
      // setOrigin(0,0): Shape-геометрия задана относительно центра (точки
      // вокруг 0,0), а дефолтный origin 0.5 сдвигал бы и отрисовку, и
      // хит-тест на displayOrigin — гекс должен лежать ровно в (x, y).
      const poly = this.add
        .polygon(x, y, polygonPoints, color)
        .setOrigin(0, 0)
        .setStrokeStyle(1, 0x0b0f14, 0.6);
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

      // GH #3: снятие тумана — плавное проявление гекса; без смены
      // тумана — статичная альфа как раньше.
      const key = `${hex.q},${hex.r}`;
      const targetAlpha = hex.fog === "visible" ? 1 : 0.45;
      const fogLifted = !worldChanged && hex.fog === "visible" && this.prevFog.get(key) !== "visible";
      poly.setAlpha(fogLifted ? 0.3 : targetAlpha);
      if (fogLifted) {
        this.tweens.add({ targets: poly, alpha: targetAlpha, duration: FOG_FADE_MS, ease: "Sine.easeOut" });
      }
      this.prevFog.set(key, hex.fog);

      // Индикация доступного хода (issue 18): обводка по периметру гекса
      // (не круг — маркер обязан совпадать с границами ячейки).
      if (isMoveTarget) {
        const ring = this.add
          .polygon(x, y, polygonPoints)
          .setOrigin(0, 0)
          .setStrokeStyle(2, 0xe8f1ff, 0.85)
          .setFillStyle(0xffffff, 0.10);
        this.markerLayer!.add(ring);
      }

      // Маркер события (сервер отдаёт только visible): спрайт слота из
      // темы (GH #2), при его отсутствии — жёлтый круг как раньше.
      // GH #3: «опасные» события (бой/данж/пещера) пульсируют.
      // Бой (issue #16): каждый враг — своя моделька (enemy-N по типу из
      // события); без типов — старый тир-фолбэк. Группа — веер с наложением.
      if (hex.event) {
        if (hex.event.kind === "battle") {
          const count = Math.min(3, hex.event.enemies ?? 1);
          let tier = 0;
          for (let i = 0; i < hex.event.id.length; i++) tier += hex.event.id.charCodeAt(i);
          const tierSlot = `enemy-t${(tier % 3) + 1}` as SpriteSlot;
          const types = hex.event.enemyTypes ?? [];
          let drew = false;
          for (let i = 0; i < count; i++) {
            const slot = (types[i] ? enemySpriteSlot(theme, types[i]!) : null) ?? tierSlot;
            const spread = (i - (count - 1) / 2) * 7;
            const lift = i % 2 === 0 ? -1 : 1;
            const sprite = addSlotImage(this, slot, x + spread, y + lift - 2);
            if (sprite) {
              drew = true;
              this.markerLayer!.add(sprite);
              this.addPulse(sprite);
            }
          }
          if (!drew) {
            const marker = this.add
              .circle(x, y, 5, 0xffd75e)
              .setOrigin(0, 0)
              .setStrokeStyle(1, 0x101418);
            this.markerLayer!.add(marker);
            this.addPulse(marker);
          }
        } else {
          const slot = EVENT_SPRITE_SLOT[hex.event.kind];
          const sprite = slot ? addSlotImage(this, slot, x, y - 2) : null;
          if (sprite) {
            this.markerLayer!.add(sprite);
            if (PULSING_EVENTS.has(hex.event.kind)) this.addPulse(sprite);
          } else {
            const marker = this.add
              .circle(x, y, 5, 0xffd75e)
              .setOrigin(0, 0)
              .setStrokeStyle(1, 0x101418);
            this.markerLayer!.add(marker);
            if (PULSING_EVENTS.has(hex.event.kind)) this.addPulse(marker);
          }
        }
      }
    }

    // Маркер игрока — персистентный: ходит твином между гексами (GH #3).
    const p = hexToPixel(view.playerPosition.q, view.playerPosition.r);
    this.updateHeroMarker(p.x, p.y, worldChanged, view.inventory.equipment);
    // Герой сходил — кольцо выбора гекса больше неактуально, убираем.
    if (
      this.lastPlayerPos &&
      (this.lastPlayerPos.q !== view.playerPosition.q ||
        this.lastPlayerPos.r !== view.playerPosition.r)
    ) {
      this.clearSelectedRing();
    }
    this.lastPlayerPos = { ...view.playerPosition };

    // Сопартийцы (issue #10): чужие герои по их персональным позициям —
    // тот же спрайт героя с зеленоватым оттенком, меньше размером.
    const party = view.party ?? [];
    const seen = new Set<string>();
    const mateImg = getContentSprite("hero");
    if (mateImg) {
      const key = spriteTextureKey("hero");
      if (!this.textures.exists(key)) this.textures.addImage(key, mateImg);
      for (const mate of party) {
        const mp = hexToPixel(mate.q, mate.r);
        seen.add(mate.playerId);
        let marker = this.partyMarkers.get(mate.playerId);
        if (!marker) {
          marker = this.add
            .image(mp.x, mp.y - 2, key)
            .setScale(SPRITE_SCALE * 0.9)
            .setTint(0x86efac);
          this.partyMarkers.set(mate.playerId, marker);
        } else {
          marker.setPosition(mp.x, mp.y - 2);
        }
      }
    }
    for (const [id, marker] of this.partyMarkers) {
      if (!seen.has(id)) {
        marker.destroy();
        this.partyMarkers.delete(id);
      }
    }

    // Центрируем камеру на игроке при первом рендере.
    if (!this.centeredOnPlayer) {
      this.centeredOnPlayer = true;
      this.cameras.main.centerOn(p.x, p.y);
    }
  }

  /** Снять кольцо выбора гекса (метод — чтобы TS не сужал поле до null). */
  private clearSelectedRing(): void {
    this.selectedRing?.destroy();
    this.selectedRing = null;
  }

  /** Пульс маркера «агро»-события (GH #3): дыхание масштабом. */
  private addPulse(target: Phaser.GameObjects.GameObject & { scale: number }): void {
    this.tweens.add({
      targets: target,
      scale: target.scale * 1.12,
      duration: 650,
      ease: "Sine.easeInOut",
      yoyo: true,
      repeat: -1,
    });
  }

  /** Композитная текстура аватара по экипировке (issue #13); null — нет базы. */
  private ensureHeroAvatarTexture(
    equipment: Parameters<typeof playerAvatarLayers>[1],
  ): string | null {
    const layers = playerAvatarLayers(theme, equipment);
    if (!layers) return null;
    const key = `hero-avatar:${layers.join("|")}`;
    if (this.textures.exists(key)) return key;
    // Issue #15: не хватает оверлеев — композитим из того, что загрузилось
    // (раньше весь герой превращался в «синий кружок»). База обязательна.
    const imgs: HTMLImageElement[] = [];
    for (const src of layers) {
      const img = getSpriteByUrl(src);
      if (img) imgs.push(img);
    }
    const baseLoaded = imgs.some((img) => img.src.endsWith("/hero.png"));
    if (!baseLoaded) return null;
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d")!;
    for (const img of imgs) ctx.drawImage(img, 0, 0);
    this.textures.addCanvas(key, canvas);
    return key;
  }

  /** Создаёт или двигает маркер героя; при worldChanged — без твина. */
  private updateHeroMarker(
    x: number,
    y: number,
    jump: boolean,
    equipment: Parameters<typeof playerAvatarLayers>[1],
  ): void {
    const key = this.ensureHeroAvatarTexture(equipment);
    if (key) {
      if (
        !(this.heroMarker instanceof Phaser.GameObjects.Image) ||
        this.heroMarker.texture.key !== key
      ) {
        // Первое создание, замена фолбэк-круга или смена экипировки.
        this.heroMarker?.destroy();
        this.heroMarker = this.add.image(x, y - 2, key).setScale(SPRITE_SCALE);
        return;
      }
      this.moveHero(x, y, jump);
      return;
    }
    // Фолбэк (спрайта героя нет совсем) — тихий серый маркер без яркой
    // синей обводки (issue #15: синий кружок около героя не нужен).
    if (!this.heroMarker || this.heroMarker instanceof Phaser.GameObjects.Image) {
      this.heroMarker?.destroy();
      this.heroMarker = this.add
        .circle(x, y, 6, 0xffffff, 0.25)
        .setStrokeStyle(1, 0x94a3b8, 0.7);
      return;
    }
    this.moveHero(x, y, jump);
  }

  /** Ход героя: твин к новому гексу; jump (смена мира) — мгновенно. */
  private moveHero(x: number, y: number, jump: boolean): void {
    const marker = this.heroMarker!;
    this.tweens.killTweensOf(marker);
    if (jump) {
      marker.setPosition(x, y - 2);
      return;
    }
    this.tweens.add({
      targets: marker,
      x,
      y: y - 2,
      duration: HERO_MOVE_MS,
      ease: "Sine.easeInOut",
    });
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
    // Страховка от «прилипшего» курсора: если pointerup случился вне
    // канваса (например, клик увёл нас на экран боя и обратно), Phaser
    // может не доставить up — глушим drag и по окну.
    const stopDrag = () => {
      dragging = false;
    };
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    this.events.once(Phaser.Scenes.Events.DESTROY, () => {
      window.removeEventListener("pointerup", stopDrag);
      window.removeEventListener("pointercancel", stopDrag);
    });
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
        if (obj.getData("moveTarget") === true) {
          // Ход: кольцо выбора не рисуем — иначе белый круг остаётся
          // на гексе, с которого герой уже ушёл.
          this.clearSelectedRing();
          this.eventsRef.onHexMove?.({ q, r });
          return;
        }
        if (this.selectedRing) this.selectedRing.destroy();
        // Issue #15: контур гекса (как у подсветки ходов), а не большой круг —
        // «прилипший» кружок портил вид карты.
        this.selectedRing = this.add
          .polygon(obj.x, obj.y, hexCorners())
          .setOrigin(0, 0)
          .setStrokeStyle(2, 0xffffff, 0.9)
          .setFillStyle(0xffffff, 0.08);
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
