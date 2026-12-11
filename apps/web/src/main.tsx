import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadContentSprites } from "./content-sprites.js";
import "./index.css";

const container = document.getElementById("root");
if (!container) throw new Error("#root не найден");

// Спрайты темы (GH #2) поднимаем до первого рендера: WorldScene регистрирует
// из них текстуры Phaser сразу, без промежуточного полигонного кадра.
// Сбой загрузки слота не блокирует старт — фолбэк на месте.
void loadContentSprites().finally(() => {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
