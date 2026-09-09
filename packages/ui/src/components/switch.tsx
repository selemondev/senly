"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type SwitchProps = ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>;

const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
	{ className, ...props },
	ref,
) {
	return (
		<SwitchPrimitive.Root
			ref={ref}
			data-slot="switch"
			className={cn("senly-switch", className)}
			{...props}
		>
			<SwitchPrimitive.Thumb
				data-slot="switch-thumb"
				className="senly-switch__thumb"
			/>
		</SwitchPrimitive.Root>
	);
});

export type { SwitchProps };
export { Switch };
