/// <reference path="../styles.d.ts" />
import "../components/resizable.css";
import type { ComponentProps } from "svelte";

import type ResizableHandleComponent from "./components/resizable-handle.svelte";

export { default as ResizableHandle } from "./components/resizable-handle.svelte";
export { default as ResizablePanel } from "./components/resizable-panel.svelte";
export { default as ResizablePanelGroup } from "./components/resizable-panel-group.svelte";

export type ResizableHandleProps = ComponentProps<
	typeof ResizableHandleComponent
>;
