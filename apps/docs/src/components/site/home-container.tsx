"use client";

import type { ComponentProps } from "react";

import { SiteFooter } from "./footer";

export function HomeContainer({
	className,
	children,
	...props
}: Omit<ComponentProps<"main">, "ref">) {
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
