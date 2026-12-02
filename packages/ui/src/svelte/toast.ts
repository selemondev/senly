/// <reference path="../styles.d.ts" />
import "../components/button.css";
import "../components/toast.css";
import type { ComponentProps } from "svelte";

import type ToasterComponent from "./components/toaster.svelte";

export { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift.js";
export { toast } from "./components/toast-store.svelte.js";
export type {
	Settled,
	Toast,
	ToastAction,
	ToastContent,
	ToastId,
	ToastOutcome,
	ToastOutcomeType,
	ToastPatch,
	ToastPromiseSteps,
	ToastType,
} from "./components/toast-store.svelte.js";
export { default as Toaster } from "./components/toaster.svelte";

export type ToasterProps = ComponentProps<typeof ToasterComponent>;
