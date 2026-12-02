/// <reference path="../styles.d.ts" />
import "../components/drawer.css";
import type { ComponentProps } from "svelte";

import type DrawerComponent from "./components/drawer.svelte";

export { default as Drawer } from "./components/drawer.svelte";
export { default as DrawerClose } from "./components/drawer-close.svelte";
export { default as DrawerContent } from "./components/drawer-content.svelte";
export { default as DrawerDescription } from "./components/drawer-description.svelte";
export { default as DrawerFooter } from "./components/drawer-footer.svelte";
export { default as DrawerHeader } from "./components/drawer-header.svelte";
export { default as DrawerTitle } from "./components/drawer-title.svelte";
export { default as DrawerTrigger } from "./components/drawer-trigger.svelte";

export type DrawerProps = ComponentProps<typeof DrawerComponent>;
