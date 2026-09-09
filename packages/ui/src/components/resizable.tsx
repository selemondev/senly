"use client";

import type { ComponentPropsWithoutRef } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";

import { cn } from "../lib/utils";

function ResizablePanelGroup({
	className,
	...props
}: ComponentPropsWithoutRef<typeof Group>) {
	return (
		<Group
			data-slot="resizable-panel-group"
			className={cn("senly-resizable", className)}
			{...props}
		/>
	);
}

const ResizablePanel = Panel;

type ResizableHandleProps = ComponentPropsWithoutRef<typeof Separator> & {
	withHandle?: boolean;
};

function ResizableHandle({
	className,
	withHandle,
	...props
}: ResizableHandleProps) {
	return (
		<Separator
			data-slot="resizable-handle"
			className={cn("senly-resizable__handle", className)}
			{...props}
		>
			{withHandle ? <div className="senly-resizable__grip" /> : null}
		</Separator>
	);
}

export type { ResizableHandleProps };
export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
