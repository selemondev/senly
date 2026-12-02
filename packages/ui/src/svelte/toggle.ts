/// <reference path="../styles.d.ts" />
import "../components/toggle.css";

export { default as Toggle } from "./components/toggle.svelte";
export type { ToggleProps } from "./components/toggle.svelte";
export type {
	ToggleSize,
	ToggleVariant,
	ToggleVariantOptions,
} from "./components/toggle-variants.js";
export { toggleVariants } from "./components/toggle-variants.js";
