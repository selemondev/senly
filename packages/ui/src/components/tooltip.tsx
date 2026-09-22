"use client";

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type TooltipProviderProps = ComponentPropsWithoutRef<
	typeof TooltipPrimitive.Provider
>;

function TooltipProvider({ delay = 400, ...props }: TooltipProviderProps) {
	return <TooltipPrimitive.Provider delay={delay} {...props} />;
}

type TooltipProps = ComponentPropsWithoutRef<typeof TooltipPrimitive.Root>;

function Tooltip(props: TooltipProps) {
	return <TooltipPrimitive.Root {...props} />;
}

type TooltipTriggerProps = ComponentPropsWithoutRef<
	typeof TooltipPrimitive.Trigger
>;

const TooltipTrigger = forwardRef<HTMLButtonElement, TooltipTriggerProps>(
	function TooltipTrigger(props, ref) {
		return (
			<TooltipPrimitive.Trigger
				ref={ref}
				data-slot="tooltip-trigger"
				{...props}
			/>
		);
	},
);

type TooltipContentProps = ComponentPropsWithoutRef<
	typeof TooltipPrimitive.Popup
> & {
	side?: TooltipPrimitive.Positioner.Props["side"];
	align?: TooltipPrimitive.Positioner.Props["align"];
	sideOffset?: number;
};

const TooltipContent = forwardRef<HTMLDivElement, TooltipContentProps>(
	function TooltipContent(
		{ className, side, align, sideOffset = 6, children, ...props },
		ref,
	) {
		return (
			<TooltipPrimitive.Portal>
				<TooltipPrimitive.Positioner
					className="senly-tooltip__positioner"
					side={side}
					align={align}
					sideOffset={sideOffset}
				>
					<TooltipPrimitive.Popup
						ref={ref}
						data-slot="tooltip-content"
						className={cn("senly-tooltip", className)}
						{...props}
					>
						{children}
					</TooltipPrimitive.Popup>
				</TooltipPrimitive.Positioner>
			</TooltipPrimitive.Portal>
		);
	},
);

export type { TooltipContentProps, TooltipProps, TooltipTriggerProps };
export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
