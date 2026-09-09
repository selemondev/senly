"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type SliderProps = ComponentPropsWithoutRef<typeof SliderPrimitive.Root>;

const Slider = forwardRef<HTMLDivElement, SliderProps>(function Slider(
	{ className, ...props },
	ref,
) {
	return (
		<SliderPrimitive.Root
			ref={ref}
			data-slot="slider"
			className={cn("senly-slider", className)}
			{...props}
		>
			<SliderPrimitive.Control className="senly-slider__control">
				<SliderPrimitive.Track className="senly-slider__track">
					<SliderPrimitive.Indicator className="senly-slider__indicator" />
					<SliderPrimitive.Thumb className="senly-slider__thumb" />
				</SliderPrimitive.Track>
			</SliderPrimitive.Control>
		</SliderPrimitive.Root>
	);
});

export type { SliderProps };
export { Slider };
