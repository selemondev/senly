/// <reference path="../styles.d.ts" />
import "../components/dialog.css";
import type { ComponentProps } from "svelte";

import type AlertDialogComponent from "./components/alert-dialog.svelte";

export { default as AlertDialog } from "./components/alert-dialog.svelte";
export { default as AlertDialogClose } from "./components/alert-dialog-close.svelte";
export { default as AlertDialogContent } from "./components/alert-dialog-content.svelte";
export { default as AlertDialogDescription } from "./components/alert-dialog-description.svelte";
export { default as AlertDialogFooter } from "./components/alert-dialog-footer.svelte";
export { default as AlertDialogHeader } from "./components/alert-dialog-header.svelte";
export { default as AlertDialogTitle } from "./components/alert-dialog-title.svelte";
export { default as AlertDialogTrigger } from "./components/alert-dialog-trigger.svelte";

export type AlertDialogProps = ComponentProps<typeof AlertDialogComponent>;
