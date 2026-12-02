/// <reference path="../styles.d.ts" />
import "../components/sheet.css";
import type { ComponentProps } from "svelte";

import type SheetContentComponent from "./components/sheet-content.svelte";
import type SheetComponent from "./components/sheet.svelte";

export { default as Sheet } from "./components/sheet.svelte";
export { default as SheetClose } from "./components/sheet-close.svelte";
export { default as SheetContent } from "./components/sheet-content.svelte";
export { default as SheetDescription } from "./components/sheet-description.svelte";
export { default as SheetFooter } from "./components/sheet-footer.svelte";
export { default as SheetHeader } from "./components/sheet-header.svelte";
export { default as SheetTitle } from "./components/sheet-title.svelte";
export { default as SheetTrigger } from "./components/sheet-trigger.svelte";

export type SheetContentProps = ComponentProps<typeof SheetContentComponent>;
export type SheetProps = ComponentProps<typeof SheetComponent>;
export type { ModalSide as SheetSide } from "./components/modal-content.svelte";
