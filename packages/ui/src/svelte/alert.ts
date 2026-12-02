/// <reference path="../styles.d.ts" />
import "../components/alert.css";

export { default as Alert } from "./components/alert.svelte";
export type { AlertProps } from "./components/alert.svelte";
export { default as AlertDescription } from "./components/alert-description.svelte";
export { default as AlertTitle } from "./components/alert-title.svelte";
export type {
	AlertVariant,
	AlertVariantOptions,
} from "./components/alert-variants.js";
export { alertVariants } from "./components/alert-variants.js";
