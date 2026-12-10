import "./style.css";
import { renderShell } from "./shell";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("нет корневого элемента #app");
renderShell(root);
