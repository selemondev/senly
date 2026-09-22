"use client";

import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type HoverCardProps = ComponentPropsWithoutRef<
	typeof PreviewCardPrimitive.Root
>;

function HoverCard(props: HoverCardProps) {
	return <PreviewCardPrimitive.Root {...props} />;
}

const HoverCardTrigger = forwardRef<
	HTMLAnchorElement,
	ComponentPropsWithoutRef<typeof PreviewCardPrimitive.Trigger>
>(function HoverCardTrigger(props, ref) {
	return (
		<PreviewCardPrimitive.Trigger
			ref={ref}
			data-slot="hover-card-trigger"
			{...props}
		/>
	);
});

type HoverCardContentProps = ComponentPropsWithoutRef<
	typeof PreviewCardPrimitive.Popup
> & {
	side?: PreviewCardPrimitive.Positioner.Props["side"];
	align?: PreviewCardPrimitive.Positioner.Props["align"];
	sideOffset?: number;
};

const HoverCardContent = forwardRef<HTMLDivElement, HoverCardContentProps>(
	function HoverCardContent(
		{ className, side, align = "center", sideOffset = 8, children, ...props },
		ref,
	) {
		return (
			<PreviewCardPrimitive.Portal>
				<PreviewCardPrimitive.Positioner
					className="senly-popover__positioner"
					side={side}
					align={align}
					sideOffset={sideOffset}
				>
					<PreviewCardPrimitive.Popup
						ref={ref}
						data-slot="hover-card-content"
						className={cn("senly-popover", className)}
						{...props}
					>
						{children}
					</PreviewCardPrimitive.Popup>
				</PreviewCardPrimitive.Positioner>
			</PreviewCardPrimitive.Portal>
		);
	},
);

export type { HoverCardContentProps, HoverCardProps };
export { HoverCard, HoverCardContent, HoverCardTrigger };
