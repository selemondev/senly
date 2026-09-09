"use client";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const RadioGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof RadioGroupPrimitive>
>(function RadioGroup({ className, ...props }, ref) {
	return (
		<RadioGroupPrimitive
			ref={ref}
			data-slot="radio-group"
			className={cn("senly-radio-group", className)}
			{...props}
		/>
	);
});

const RadioGroupItem = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof RadioPrimitive.Root>
>(function RadioGroupItem({ className, ...props }, ref) {
	return (
		<RadioPrimitive.Root
			ref={ref}
			data-slot="radio-group-item"
			className={cn("senly-radio", className)}
			{...props}
		>
			<RadioPrimitive.Indicator className="senly-radio__indicator" />
		</RadioPrimitive.Root>
	);
});

export { RadioGroup, RadioGroupItem };
