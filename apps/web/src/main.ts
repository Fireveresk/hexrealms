import Phaser from "phaser";
import { WorldScene } from "./scenes/WorldScene.js";

const hud = document.getElementById("hud");

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  parent: "app",
  backgroundColor: "#0b0f14",
  scale: {
    mode: Phaser.Scale.RESIZE,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: window.innerWidth,
    height: window.innerHeight,
  },
  scene: [WorldScene],
  // Спайк: проверяем и Canvas, и WebGL fallback через Phaser.AUTO.
};

const game = new Phaser.Game(config);

game.events.once(Phaser.Core.Events.READY, () => {
  const rendererName =
    game.renderer.type === Phaser.WEBGL ? "WebGL" : "Canvas";
  hud!.textContent = `HEXREALMS spike\nрендерер: ${rendererName}\nмир: генерируется…`;
});

export function setHud(text: string): void {
  hud!.textContent = text;
}
