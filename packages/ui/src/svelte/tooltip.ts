/// <reference path="../styles.d.ts" />
import "../components/tooltip.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type TooltipContentComponent from "./components/tooltip-content.svelte";
import type TooltipTriggerComponent from "./components/tooltip-trigger.svelte";
import type TooltipComponent from "./components/tooltip.svelte";

export { default as Tooltip } from "./components/tooltip.svelte";
export { default as TooltipContent } from "./components/tooltip-content.svelte";
export { default as TooltipProvider } from "./components/tooltip-provider.svelte";
export { default as TooltipTrigger } from "./components/tooltip-trigger.svelte";

export type TooltipContentProps = ComponentProps<
	typeof TooltipContentComponent
>;
export type TooltipProps = ComponentProps<typeof TooltipComponent>;
export type TooltipTriggerProps = ComponentProps<
	typeof TooltipTriggerComponent
>;
