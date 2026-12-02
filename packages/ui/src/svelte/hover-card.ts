/// <reference path="../styles.d.ts" />
import "../components/popover.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type HoverCardContentComponent from "./components/hover-card-content.svelte";
import type HoverCardComponent from "./components/hover-card.svelte";

export { default as HoverCard } from "./components/hover-card.svelte";
export { default as HoverCardContent } from "./components/hover-card-content.svelte";
export { default as HoverCardTrigger } from "./components/hover-card-trigger.svelte";

export type HoverCardContentProps = ComponentProps<
	typeof HoverCardContentComponent
>;
export type HoverCardProps = ComponentProps<typeof HoverCardComponent>;
