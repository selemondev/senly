/// <reference path="../styles.d.ts" />
import "../components/dropdown-menu.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type ContextMenuItemComponent from "./components/context-menu-item.svelte";
import type ContextMenuComponent from "./components/context-menu.svelte";

export { default as ContextMenu } from "./components/context-menu.svelte";
export { default as ContextMenuContent } from "./components/context-menu-content.svelte";
export { default as ContextMenuGroup } from "./components/context-menu-group.svelte";
export { default as ContextMenuItem } from "./components/context-menu-item.svelte";
export { default as ContextMenuLabel } from "./components/context-menu-label.svelte";
export { default as ContextMenuSeparator } from "./components/context-menu-separator.svelte";
export { default as ContextMenuShortcut } from "./components/context-menu-shortcut.svelte";
export { default as ContextMenuTrigger } from "./components/context-menu-trigger.svelte";

export type ContextMenuItemProps = ComponentProps<
	typeof ContextMenuItemComponent
>;
export type ContextMenuProps = ComponentProps<typeof ContextMenuComponent>;
