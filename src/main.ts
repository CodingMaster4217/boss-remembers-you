import "./style.css";
import { Game } from "./game";

const canvas = document.querySelector<HTMLCanvasElement>("#game");
const status = document.querySelector<HTMLParagraphElement>("#status");
const wipe = document.querySelector<HTMLButtonElement>("#wipe");

if (!canvas || !status || !wipe) {
  throw new Error("Page is missing the game canvas, status line, or wipe button.");
}

const game = new Game(canvas, (msg) => {
  status.textContent = msg;
});

wipe.addEventListener("click", () => {
  game.wipeMemory();
  canvas.focus();
});

canvas.tabIndex = 0;
canvas.focus();
game.start();
