/// <reference path="../styles.d.ts" />
import "../components/button.css";
import "../components/toast.css";

export { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
export { default as Toaster } from "./components/Toaster.vue";
export type { ToasterProps } from "./components/Toaster.vue";
export { toast } from "./components/toast-store";
export type {
	Settled,
	Toast,
	ToastAction,
	ToastContent,
	ToastId,
	ToastNode,
	ToastOutcome,
	ToastOutcomeType,
	ToastPatch,
	ToastPromiseSteps,
	ToastType,
} from "./components/toast-store";
