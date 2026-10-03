"use client";

import type { ComponentProps } from "react";

import { SiteFooter } from "./footer";

export function HomeContainer({
	className,
	children,
	...props
}: Omit<ComponentProps<"main">, "ref">) {
	// overflow-x: clip, not hidden: decorative bleed can't widen the page, and no scroll
	// container is created, so the sticky header keeps working.
	return (
		<div
			id="nd-home-layout"
			{...props}
			className={`flex flex-1 flex-col overflow-x-clip [--fd-layout-width:1400px] ${className ?? ""}`}
		>
			{children}
			<SiteFooter />
		</div>
	);
}
