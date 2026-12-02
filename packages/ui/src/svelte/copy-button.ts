/// <reference path="../styles.d.ts" />
import "../components/button.css";
import "../components/copy-button.css";

export { default as CopyButton } from "./components/copy-button.svelte";
export type { CopyButtonProps } from "./components/copy-button.svelte";
export type { Copy, CopyRequest } from "./components/copy.js";
export { useCopy } from "./components/copy.js";
