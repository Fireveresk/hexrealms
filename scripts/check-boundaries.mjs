/**
 * Boundary-чек: game-domain — чистое доменное ядро.
 * Запрещённые импорты (любые внешние зависимости и node:-модули)
 * ломают сборку. Запускается в CI через `pnpm check:boundaries`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const domainSrc = join(root, "packages", "game-domain", "src");

const FORBIDDEN = [
  /^node:/,
  /^react/,
  /^react-dom/,
  /^phaser/,
  /^pixi/,
  /^drizzle/,
  /^pg/,
  /^postgres/,
  /^colyseus/,
  /^@supabase/,
  /^express/,
  /^fastify/,
  /^ws$/,
  /^zod/,
];

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

const IMPORT_RE = /import\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g;

let failures = 0;
for (const file of walk(domainSrc)) {
  const code = readFileSync(file, "utf8");
  for (const match of code.matchAll(IMPORT_RE)) {
    const spec = match[1];
    if (spec.startsWith(".")) continue; // относительные импорты разрешены
    const hit = FORBIDDEN.find((re) => re.test(spec));
    if (hit) {
      failures++;
      console.error(
        `BOUNDARY VIOLATION: ${relative(root, file)} импортирует "${spec}" (запрещено правилом ${hit})`,
      );
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} нарушений границ домена.`);
  process.exit(1);
}
console.log("Boundary check OK: game-domain не импортирует внешние зависимости.");
