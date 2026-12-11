/**
 * Реестр контент-паков: единственная точка, через которую engine
 * получает контент. Регистрация валидирует манифест, совместимость
 * движка, хеши ассетов и схему содержимого по типу пака.
 */
import {
  ContentPackManifestSchema,
  engineSupports,
  type ContentPackManifest,
} from "./manifest.js";
import { ScenarioTuningSchema, type ScenarioTuning } from "./scenario.js";
import { parseThemePack, type ThemePack } from "./theme.js";
import { hashContent } from "./hash.js";
import { DEFAULT_PACK_ID, ENGINE_VERSION, defaultManifest, defaultTheme } from "./packs/default.js";

export type PackData = ThemePack | ScenarioTuning;

export interface RegisteredPack {
  manifest: ContentPackManifest;
  data: PackData;
}

export class ContentRegistry {
  private packs = new Map<string, RegisteredPack>();

  /** Регистрация пака: манифест + данные. Бросает Error при любой невалидности. */
  register(manifestRaw: unknown, data: unknown): RegisteredPack {
    const manifest = ContentPackManifestSchema.parse(manifestRaw);
    if (!engineSupports(ENGINE_VERSION, manifest.engineCompat)) {
      throw new Error(
        `пак "${manifest.packId}" несовместим: engine ${ENGINE_VERSION}, пак требует ${manifest.engineCompat}`,
      );
    }
    const parsed = this.parseData(manifest, data);
    this.verifyHashes(manifest, parsed);
    const pack: RegisteredPack = { manifest, data: parsed };
    this.packs.set(manifest.packId, pack);
    return pack;
  }

  private parseData(manifest: ContentPackManifest, data: unknown): PackData {
    if (manifest.type === "theme") return parseThemePack(data);
    return ScenarioTuningSchema.parse(data);
  }

  /** Хеш каждого ассета манифеста должен совпадать с хешем фактических данных. */
  private verifyHashes(manifest: ContentPackManifest, data: PackData): void {
    const byId: Record<string, unknown> =
      manifest.type === "theme"
        ? {
            tiles: (data as ThemePack).tiles,
            "enemy-names": (data as ThemePack).enemyNames,
            "player-name": (data as ThemePack).playerName,
            ui: (data as ThemePack).ui,
            // GH #2: sprite-map ассет валиден только если тема его определяет.
            ...((data as ThemePack).sprites ? { sprites: (data as ThemePack).sprites } : {}),
          }
        : { tuning: data };
    for (const asset of manifest.assets) {
      const actual = byId[asset.id];
      if (actual === undefined) {
        throw new Error(`пак "${manifest.packId}": ассет "${asset.id}" не найден в данных`);
      }
      const actualHash = hashContent(actual);
      if (actualHash !== asset.hash) {
        throw new Error(
          `пак "${manifest.packId}": хеш ассета "${asset.id}" ${asset.hash} ≠ фактическому ${actualHash}`,
        );
      }
    }
  }

  has(packId: string): boolean {
    return this.packs.has(packId);
  }

  /** Пак по packId. Бросает Error для неизвестного packId — движок не должен молчать. */
  get(packId: string): RegisteredPack {
    const pack = this.packs.get(packId);
    if (!pack) throw new Error(`контент-пак "${packId}" не зарегистрирован`);
    return pack;
  }

  getTheme(packId: string): ThemePack {
    const pack = this.get(packId);
    if (pack.manifest.type !== "theme") {
      throw new Error(`пак "${packId}" — не тема (type: ${pack.manifest.type})`);
    }
    return pack.data as ThemePack;
  }

  getScenario(packId: string): ScenarioTuning {
    const pack = this.get(packId);
    if (pack.manifest.type !== "scenario") {
      throw new Error(`пак "${packId}" — не сценарий (type: ${pack.manifest.type})`);
    }
    return pack.data as ScenarioTuning;
  }

  list(): ContentPackManifest[] {
    return [...this.packs.values()].map((p) => p.manifest);
  }
}

/** Реестр с зарегистрированной дефолтной темой. */
export function createDefaultRegistry(): ContentRegistry {
  const registry = new ContentRegistry();
  registry.register(defaultManifest(), defaultTheme);
  return registry;
}

export { DEFAULT_PACK_ID };
