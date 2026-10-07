"use client";

import { useRef, type ReactNode } from "react";

import { usePlayback } from "../kit/client";

import "./platform.css";

/** The card grid; its art animates only while the section is the page's active playback scope. */
export function PlatformGrid({
	className,
	children,
}: {
	className: string;
	children: ReactNode;
}) {
	const ref = useRef<HTMLUListElement>(null);
	const { active, reduced } = usePlayback(ref);
	return (
		<ul
			ref={ref}
			data-playing={active && !reduced ? "" : undefined}
			className={`platform-grid ${className}`}
		>
			{children}
		</ul>
	);
}
