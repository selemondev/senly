/// <reference path="../styles.d.ts" />
import "../components/dropdown-menu.css";
import "../components/menubar.css";
import "./floating.css";
import type { ComponentProps } from "svelte";

import type MenubarItemComponent from "./components/menubar-item.svelte";

export { default as Menubar } from "./components/menubar.svelte";
export { default as MenubarContent } from "./components/menubar-content.svelte";
export { default as MenubarGroup } from "./components/menubar-group.svelte";
export { default as MenubarItem } from "./components/menubar-item.svelte";
export { default as MenubarLabel } from "./components/menubar-label.svelte";
export { default as MenubarMenu } from "./components/menubar-menu.svelte";
export { default as MenubarSeparator } from "./components/menubar-separator.svelte";
export { default as MenubarShortcut } from "./components/menubar-shortcut.svelte";
export { default as MenubarTrigger } from "./components/menubar-trigger.svelte";

export type MenubarItemProps = ComponentProps<typeof MenubarItemComponent>;
