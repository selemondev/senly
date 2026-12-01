"use client";

import type { ComponentProps } from "react";

import { HERO_END_ID } from "../landing/hero-end";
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
			className={`@container flex flex-1 flex-col overflow-x-clip [--fd-layout-width:1400px] ${className ?? ""}`}
		>
			<link rel="expect" href={`#${HERO_END_ID}`} blocking="render" />
			{children}
			<SiteFooter />
		</div>
	);
}
