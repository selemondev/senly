import { createContext } from "svelte";

export interface ToolbarState {
	readonly orientation: "horizontal" | "vertical";
	readonly disabled: boolean;
	active: HTMLElement | null;
}

export interface ToolbarGroupState {
	readonly disabled: boolean;
}

export const [getToolbar, setToolbar] = createContext<ToolbarState>();

export const [getToolbarGroup, setToolbarGroup, hasToolbarGroup] =
	createContext<ToolbarGroupState>();

export const TOOLBAR_ITEM = "data-senly-toolbar-item";
