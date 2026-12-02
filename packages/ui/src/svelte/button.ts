/// <reference path="../styles.d.ts" />
import "../components/button.css";

export { default as Button } from "./components/button.svelte";
export type { ButtonProps } from "./components/button.svelte";
export type {
	ButtonSize,
	ButtonVariant,
	ButtonVariantOptions,
} from "./components/variants.js";
export { buttonVariants } from "./components/variants.js";
