/// <reference path="../styles.d.ts" />
import "../components/dropdown-menu.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type DropdownMenuContentComponent from "./components/dropdown-menu-content.svelte";
import type DropdownMenuItemComponent from "./components/dropdown-menu-item.svelte";
import type DropdownMenuComponent from "./components/dropdown-menu.svelte";

export { default as DropdownMenu } from "./components/dropdown-menu.svelte";
export { default as DropdownMenuCheckboxItem } from "./components/dropdown-menu-checkbox-item.svelte";
export { default as DropdownMenuContent } from "./components/dropdown-menu-content.svelte";
export { default as DropdownMenuGroup } from "./components/dropdown-menu-group.svelte";
export { default as DropdownMenuItem } from "./components/dropdown-menu-item.svelte";
export { default as DropdownMenuLabel } from "./components/dropdown-menu-label.svelte";
export { default as DropdownMenuRadioGroup } from "./components/dropdown-menu-radio-group.svelte";
export { default as DropdownMenuRadioItem } from "./components/dropdown-menu-radio-item.svelte";
export { default as DropdownMenuSeparator } from "./components/dropdown-menu-separator.svelte";
export { default as DropdownMenuShortcut } from "./components/dropdown-menu-shortcut.svelte";
export { default as DropdownMenuTrigger } from "./components/dropdown-menu-trigger.svelte";

export type DropdownMenuContentProps = ComponentProps<
	typeof DropdownMenuContentComponent
>;
export type DropdownMenuItemProps = ComponentProps<
	typeof DropdownMenuItemComponent
>;
export type DropdownMenuProps = ComponentProps<typeof DropdownMenuComponent>;
