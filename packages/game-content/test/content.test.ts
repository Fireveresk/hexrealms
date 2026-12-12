/**
 * Контент-паки (Sprint 2, issue 3, D3): манифест, совместимость, хеши,
 * allowlist сценария, подмена контента по packId без правок домена.
 */
import { describe, expect, it } from "vitest";
import {
  ContentPackManifestSchema,
  ContentRegistry,
  DEFAULT_PACK_ID,
  ENGINE_COMPAT,
  ScenarioTuningSchema,
  createDefaultRegistry,
  defaultManifest,
  defaultTheme,
  engineSupports,
  hashContent,
  parseThemePack,
  type ThemePack,
} from "../src/index.js";

describe("модуль: манифест и хеши", () => {
  it("дефолтный манифест валидируется схемой", () => {
    const parsed = ContentPackManifestSchema.parse(defaultManifest());
    expect(parsed.packId).toBe(DEFAULT_PACK_ID);
    expect(parsed.type).toBe("theme");
    expect(parsed.assets.length).toBeGreaterThan(0);
  });

  it("engineSupports: диапазоны и списки клауз", () => {
    expect(engineSupports("1.0.0", ">=1.0.0 <2.0.0")).toBe(true);
    expect(engineSupports("1.9.3", ">=1.0.0 <2.0.0")).toBe(true);
    expect(engineSupports("2.0.0", ">=1.0.0 <2.0.0")).toBe(false);
    expect(engineSupports("0.9.0", ENGINE_COMPAT)).toBe(false);
    expect(engineSupports("1.2.0", "<1.0.0, >=2.0.0")).toBe(false);
  });

  it("хеш канонический: порядок ключей не влияет", () => {
    expect(hashContent({ a: 1, b: [2, 3] })).toBe(hashContent({ b: [2, 3], a: 1 }));
    expect(hashContent({ a: 1 })).not.toBe(hashContent({ a: 2 }));
  });
});

describe("модуль: схемы контента", () => {
  it("дефолтная тема валидируется, включая обязательные UI-ключи", () => {
    expect(() => parseThemePack(defaultTheme)).not.toThrow();
  });

  it("тема без стиля тирайна или UI-ключа отклоняется", () => {
    const brokenTiles = { ...defaultTheme, tiles: { ...defaultTheme.tiles } } as ThemePack;
    delete (brokenTiles.tiles as Record<string, unknown>).water;
    expect(() => parseThemePack(brokenTiles)).toThrow(/water/);

    const brokenUi = { ...defaultTheme, ui: { ...defaultTheme.ui } } as ThemePack;
    delete brokenUi.ui["tab.map"];
    expect(() => parseThemePack(brokenUi)).toThrow(/tab\.map/);
  });

  it("ScenarioTuningSchema — strict-allowlist: неизвестный ключ ломает парсинг", () => {
    expect(() => ScenarioTuningSchema.parse({ goldMultiplier: 2 })).not.toThrow();
    expect(() => ScenarioTuningSchema.parse({ unknownKnob: 1 })).toThrow();
    expect(() => ScenarioTuningSchema.parse({ enemyTierBias: 5 })).toThrow();
  });

  it("спрайт-мапа (GH #2): дефолтный пак валидируется, частичная мапа — тоже", () => {
    expect(() => parseThemePack(defaultTheme)).not.toThrow();
    expect(defaultTheme.sprites?.hero).toEqual({
      type: "image",
      src: "/sprites/classic/hero.png",
    });

    // Тема без спрайтов — валидна (полигонный фолбэк).
    const noSprites = { ...defaultTheme } as ThemePack;
    delete noSprites.sprites;
    expect(() => parseThemePack(noSprites)).not.toThrow();

    // Неизвестный слот / битый def — отказ.
    expect(() =>
      parseThemePack({ ...defaultTheme, sprites: { bogus: { type: "image", src: "x.png" } } }),
    ).toThrow();
    expect(() =>
      parseThemePack({ ...defaultTheme, sprites: { hero: { type: "image" } } }),
    ).toThrow();
    expect(() =>
      parseThemePack({
        ...defaultTheme,
        sprites: { hero: { type: "svg", svg: "<svg/>" }, chest: { type: "image", src: "c.png" } },
      }),
    ).not.toThrow();
  });
});

describe("реестр: регистрация и подмена по packId", () => {
  it("дефолтный пак регистрируется и отдаёт контент", () => {
    const registry = createDefaultRegistry();
    expect(registry.has(DEFAULT_PACK_ID)).toBe(true);
    const theme = registry.getTheme(DEFAULT_PACK_ID);
    expect(theme.enemyNames).toContain("Гоблин");
    expect(theme.playerName).toBe("Герой");
    expect(theme.tiles.plains!.color).toBe("#5a8f4d");
  });

  it("невалидный манифест / битый хеш / несовместимость — отказ", () => {
    const registry = new ContentRegistry();
    expect(() =>
      registry.register({ ...defaultManifest(), packId: "Bad Id" }, defaultTheme),
    ).toThrow();

    const badHash = defaultManifest();
    badHash.assets = badHash.assets.map((a) =>
      a.id === "enemy-names" ? { ...a, hash: "00000000" } : a,
    );
    expect(() => registry.register(badHash, defaultTheme)).toThrow(/хеш/);

    const incompat = { ...defaultManifest(), packId: "future", engineCompat: ">=2.0.0 <3.0.0" };
    expect(() => registry.register(incompat, defaultTheme)).toThrow(/несовместим/);
  });

  it("смена packId меняет контент без правок домена: вторая тема с другими именами", () => {
    const registry = createDefaultRegistry();
    const darkTheme: ThemePack = {
      ...defaultTheme,
      tiles: Object.fromEntries(
        Object.entries(defaultTheme.tiles).map(([t, s]) => [t, { ...s, color: "#1a1a2a" }]),
      ) as ThemePack["tiles"],
      enemyNames: ["Тень", "Призрак", "Вурдалак"],
      playerName: "Изгой",
      ui: { ...defaultTheme.ui, "tab.map": "Тьма" },
    };
    registry.register(
      {
        packId: "dark",
        type: "theme",
        schemaVersion: 1,
        engineCompat: ENGINE_COMPAT,
        assets: [
          { id: "tiles", kind: "tile-style", hash: hashContent(darkTheme.tiles) },
          { id: "enemy-names", kind: "enemy-name", hash: hashContent(darkTheme.enemyNames) },
          { id: "player-name", kind: "enemy-name", hash: hashContent(darkTheme.playerName) },
          { id: "ui", kind: "ui-string", hash: hashContent(darkTheme.ui) },
        ],
      },
      darkTheme,
    );

    // Тот же код движка, другой packId — другой контент.
    expect(registry.getTheme(DEFAULT_PACK_ID).enemyNames).toContain("Гоблин");
    expect(registry.getTheme("dark").enemyNames).toEqual(["Тень", "Призрак", "Вурдалак"]);
    expect(registry.getTheme("dark").ui["tab.map"]).toBe("Тьма");
    expect(registry.getTheme("dark").tiles.forest!.color).toBe("#1a1a2a");
    expect(registry.getTheme(DEFAULT_PACK_ID).tiles.forest!.color).toBe("#2f6b3a");

    // Миры по-прежнему создаются одинаково — домен не знает о паках.
    expect(registry.getTheme(DEFAULT_PACK_ID).playerName).not.toBe(registry.getTheme("dark").playerName);
  });

  it("sprite-map ассет: хеш сверяется, при отсутствии мапы в теме — отказ", () => {
    // Дефолтный пак регистрируется с sprite-map ассетом.
    const registry = createDefaultRegistry();
    const manifest = registry.get(DEFAULT_PACK_ID).manifest;
    expect(manifest.assets.some((a) => a.id === "sprites" && a.kind === "sprite-map")).toBe(true);

    // Манифест со sprite-map ассетом, но тема без мапы — отказ.
    const registry2 = new ContentRegistry();
    const manifestNoSprites = defaultManifest();
    const themeNoSprites = { ...defaultTheme } as ThemePack;
    delete themeNoSprites.sprites;
    expect(() => registry2.register(manifestNoSprites, themeNoSprites)).toThrow(/sprites/);

    // Битый хеш мапы — отказ.
    const registry3 = new ContentRegistry();
    const badSpriteHash = defaultManifest();
    badSpriteHash.assets = badSpriteHash.assets.map((a) =>
      a.id === "sprites" ? { ...a, hash: "00000000" } : a,
    );
    expect(() => registry3.register(badSpriteHash, defaultTheme)).toThrow(/хеш/);
  });

  it("неизвестный packId и несоответствие типа — ошибки", () => {
    const registry = createDefaultRegistry();
    expect(() => registry.get("nope")).toThrow(/не зарегистрирован/);
    expect(() => registry.getScenario(DEFAULT_PACK_ID)).toThrow(/не сценарий/);
  });

  it("сценарий регистрируется и отдаёт тюнинг с дефолтами", () => {
    const registry = new ContentRegistry();
    const tuning = { goldMultiplier: 1.5, dungeonLootBonus: 2 };
    // Хеш — от нормализованных данных (схема дополняет дефолты).
    const normalized = ScenarioTuningSchema.parse(tuning);
    registry.register(
      {
        packId: "rich-dungeons",
        type: "scenario",
        schemaVersion: 1,
        engineCompat: ENGINE_COMPAT,
        assets: [{ id: "tuning", kind: "scenario-tuning", hash: hashContent(normalized) }],
      },
      tuning,
    );
    const resolved = registry.getScenario("rich-dungeons");
    expect(resolved.goldMultiplier).toBe(1.5);
    expect(resolved.enemyCountBonus).toBe(0); // дефолт из схемы
  });
});

describe("модельки врагов (issue #16)", () => {
  it("enemySpriteSlot: имя/имя с номером → enemy-N, неизвестное — null", async () => {
    const { enemySpriteSlot } = await import("../src/theme.js");
    const theme = createDefaultRegistry().getTheme(DEFAULT_PACK_ID);
    // Имена боя приходят с порядковым номером («Гоблин 1»).
    expect(enemySpriteSlot(theme, "Гоблин")).toBe("enemy-0");
    expect(enemySpriteSlot(theme, "Гоблин 1")).toBe("enemy-0");
    expect(enemySpriteSlot(theme, "Волк 2")).toBe("enemy-1");
    expect(enemySpriteSlot(theme, "Гарпия")).toBe("enemy-4");
    // PvP-имена и мусор — null (фолбэк на тир).
    expect(enemySpriteSlot(theme, "Герой · соперник 3 ур.")).toBeNull();
    expect(enemySpriteSlot(theme, "Дракон")).toBeNull();
  });

  it("тема без слота enemy-N (кастомный пак) — null, а не падение", async () => {
    const { enemySpriteSlot } = await import("../src/theme.js");
    const theme: ThemePack = {
      ...defaultTheme,
      enemyNames: ["Тень", "Призрак", "Вурдалак"],
      sprites: { "enemy-t1": { type: "image", src: "/x.png" } },
    };
    expect(enemySpriteSlot(theme, "Тень")).toBeNull();
  });
});
