"use client";

import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";

export function DeferOnView({
	children,
	minHeightClass,
}: {
	children: ReactNode;
	minHeightClass: string;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		if (mounted) return;
		const node = hostRef.current;
		if (!node || typeof IntersectionObserver === "undefined") {
			setMounted(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setMounted(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "400px 0px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [mounted]);

	return (
		<div ref={hostRef} className={minHeightClass}>
			{mounted ? (
				<Suspense fallback={<div className={minHeightClass} />}>
					{children}
				</Suspense>
			) : null}
		</div>
	);
}
