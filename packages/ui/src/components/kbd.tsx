"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type KbdProps = ComponentPropsWithoutRef<"kbd">;

const Kbd = forwardRef<HTMLElement, KbdProps>(function Kbd(
	{ className, ...props },
	ref,
) {
	return (
		<kbd
			ref={ref}
			data-slot="kbd"
			className={cn("senly-kbd", className)}
			{...props}
		/>
	);
});

export type { KbdProps };
export { Kbd };
