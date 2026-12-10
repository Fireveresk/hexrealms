/**
 * Бюджет производительности (issue 21): initial bundle ≤ 2.5 MB (план, строка
 * про D10/п. 21). Проверяет суммарный размер JS-ассетов vite-сборки.
 * Запускать после `pnpm -r build`; в CI — отдельным шагом.
 */
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const BUDGET_BYTES = 2.5 * 1024 * 1024;
const distAssets = fileURLToPath(new URL("../dist/assets", import.meta.url));

let total = 0;
const files = [];
for (const name of readdirSync(distAssets)) {
  if (!name.endsWith(".js")) continue;
  const size = statSync(join(distAssets, name)).size;
  total += size;
  files.push({ name, size });
}

files.sort((a, b) => b.size - a.size);
for (const f of files) {
  console.log(`${(f.size / 1024).toFixed(1).padStart(8)} kB  ${f.name}`);
}
console.log(`${(total / 1024).toFixed(1).padStart(8)} kB  итого JS (бюджет ${(BUDGET_BYTES / 1024 / 1024).toFixed(1)} MB)`);

if (total > BUDGET_BYTES) {
  console.error(`БЮДЖЕТ ПРЕВЫШЕН: ${total} > ${BUDGET_BYTES} байт`);
  process.exit(1);
}
