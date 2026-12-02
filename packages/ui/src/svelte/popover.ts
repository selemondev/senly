/// <reference path="../styles.d.ts" />
import "../components/popover.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type PopoverContentComponent from "./components/popover-content.svelte";
import type PopoverComponent from "./components/popover.svelte";

export { default as Popover } from "./components/popover.svelte";
export { default as PopoverClose } from "./components/popover-close.svelte";
export { default as PopoverContent } from "./components/popover-content.svelte";
export { default as PopoverDescription } from "./components/popover-description.svelte";
export { default as PopoverTitle } from "./components/popover-title.svelte";
export { default as PopoverTrigger } from "./components/popover-trigger.svelte";

export type PopoverContentProps = ComponentProps<
	typeof PopoverContentComponent
>;
export type PopoverProps = ComponentProps<typeof PopoverComponent>;
