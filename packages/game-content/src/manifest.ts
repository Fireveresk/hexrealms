/**
 * Манифест контент-пакета (D3): engine читает пакет только через
 * валидированный манифест. Ассеты — декларативный список с хешами;
 * фактическое содержимое валидируется схемой по kind ассета.
 */
import { z } from "zod";

/** Типы ассетов, которые engine умеет подменять из пакета. */
export const AssetKindSchema = z.enum([
  "tile-style",
  "enemy-name",
  "ui-string",
  "scenario-tuning",
  "sprite-map",
]);
export type AssetKind = z.infer<typeof AssetKindSchema>;

export const AssetEntrySchema = z.object({
  /** Стабильный id ассета внутри пака (например, "enemy-names", "ui.hud"). */
  id: z.string().min(1),
  kind: AssetKindSchema,
  /** Хеш содержимого (fnv1a-32 от канонического JSON), сверяется при регистрации. */
  hash: z.string().regex(/^[0-9a-f]{8}$/, "ожидается fnv1a-32 hex"),
});
export type AssetEntry = z.infer<typeof AssetEntrySchema>;

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export const ContentPackManifestSchema = z.object({
  packId: z.string().regex(PACK_ID_RE, "packId: латиница, цифры, дефис"),
  type: z.enum(["theme", "scenario"]),
  schemaVersion: z.number().int().min(1),
  /** Диапазон совместимости движка, semver-строка (например, ">=1.0.0 <2.0.0"). */
  engineCompat: z.string().min(1),
  assets: z.array(AssetEntrySchema).min(1),
});
export type ContentPackManifest = z.infer<typeof ContentPackManifestSchema>;

/** Диапазон версий движка "a || b"-стиля с запятыми: ">=1.0.0 <2.0.0". */
export function engineSupports(engineVersion: string, engineCompat: string): boolean {
  const clauses = engineCompat.split(",").map((s) => s.trim()).filter(Boolean);
  return clauses.some((clause) => {
    const parts = clause.split(/\s+/).filter(Boolean);
    return parts.every((part) => {
      const m = part.match(/^(>=|<=|>|<|=)?([\d.]+)$/);
      if (!m) return false;
      const op = m[1] ?? "=";
      const v = m[2]!;
      const cmp = compareVersions(engineVersion, v);
      if (op === ">=") return cmp >= 0;
      if (op === "<=") return cmp <= 0;
      if (op === ">") return cmp > 0;
      if (op === "<") return cmp < 0;
      return cmp === 0;
    });
  });
}

/** Простое сравнение semver "x.y.z" (без pre-release — его в engineCompat нет). */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
