import { chromium } from "playwright";

const url = process.env.BASE_URL ?? "http://localhost:5173";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(url);
await page.waitForFunction(
  () => document.getElementById("hud")?.textContent?.includes("местность") ||
    document.getElementById("hud")?.textContent?.includes("мир:"),
  { timeout: 15000 },
);
await page.waitForTimeout(400);
// Клик по центру, чтобы выделить спавн и обновить HUD.
await page.mouse.click(640, 400);
await page.waitForTimeout(300);
await page.screenshot({ path: "e2e/spike-screenshot.png" });
console.log("screenshot saved");
await browser.close();
