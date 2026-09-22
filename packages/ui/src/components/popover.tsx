"use client";

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type PopoverProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Root>;

function Popover(props: PopoverProps) {
	return <PopoverPrimitive.Root {...props} />;
}

const PopoverTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof PopoverPrimitive.Trigger>
>(function PopoverTrigger(props, ref) {
	return (
		<PopoverPrimitive.Trigger
			ref={ref}
			data-slot="popover-trigger"
			{...props}
		/>
	);
});

type PopoverContentProps = ComponentPropsWithoutRef<
	typeof PopoverPrimitive.Popup
> & {
	side?: PopoverPrimitive.Positioner.Props["side"];
	align?: PopoverPrimitive.Positioner.Props["align"];
	sideOffset?: number;
};

const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(
	function PopoverContent(
		{ className, side, align = "center", sideOffset = 8, children, ...props },
		ref,
	) {
		return (
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Positioner
					className="senly-popover__positioner"
					side={side}
					align={align}
					sideOffset={sideOffset}
				>
					<PopoverPrimitive.Popup
						ref={ref}
						data-slot="popover-content"
						className={cn("senly-popover", className)}
						{...props}
					>
						{children}
					</PopoverPrimitive.Popup>
				</PopoverPrimitive.Positioner>
			</PopoverPrimitive.Portal>
		);
	},
);

const PopoverClose = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof PopoverPrimitive.Close>
>(function PopoverClose(props, ref) {
	return (
		<PopoverPrimitive.Close ref={ref} data-slot="popover-close" {...props} />
	);
});

const PopoverTitle = forwardRef<
	HTMLHeadingElement,
	ComponentPropsWithoutRef<typeof PopoverPrimitive.Title>
>(function PopoverTitle({ className, ...props }, ref) {
	return (
		<PopoverPrimitive.Title
			ref={ref}
			data-slot="popover-title"
			className={cn("senly-popover__title", className)}
			{...props}
		/>
	);
});

const PopoverDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof PopoverPrimitive.Description>
>(function PopoverDescription({ className, ...props }, ref) {
	return (
		<PopoverPrimitive.Description
			ref={ref}
			data-slot="popover-description"
			className={cn("senly-popover__description", className)}
			{...props}
		/>
	);
});

export type { PopoverContentProps, PopoverProps };
export {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
};
