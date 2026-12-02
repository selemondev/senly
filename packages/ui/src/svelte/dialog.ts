/// <reference path="../styles.d.ts" />
import "../components/dialog.css";
import type { ComponentProps } from "svelte";

import type DialogContentComponent from "./components/dialog-content.svelte";
import type DialogComponent from "./components/dialog.svelte";

export { default as Dialog } from "./components/dialog.svelte";
export { default as DialogClose } from "./components/dialog-close.svelte";
export { default as DialogContent } from "./components/dialog-content.svelte";
export { default as DialogDescription } from "./components/dialog-description.svelte";
export { default as DialogFooter } from "./components/dialog-footer.svelte";
export { default as DialogHeader } from "./components/dialog-header.svelte";
export { default as DialogTitle } from "./components/dialog-title.svelte";
export { default as DialogTrigger } from "./components/dialog-trigger.svelte";

export type DialogContentProps = ComponentProps<typeof DialogContentComponent>;
export type DialogProps = ComponentProps<typeof DialogComponent>;
