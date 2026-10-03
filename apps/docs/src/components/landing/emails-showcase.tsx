"use client";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { animate } from "motion/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
	Frame,
	cn,
	usePrefersReducedMotion,
} from "@/components/landing/kit/client";

import { EmailsStage } from "./emails-stage";

export interface ProviderVariant {
	id: string;
	name: string;
	fn: string;
	html: string;
}

const STACKED_QUERY = "(min-width: 64rem)";

function subscribeStacked(listener: () => void) {
	const query = window.matchMedia(STACKED_QUERY);
	query.addEventListener("change", listener);
	return () => query.removeEventListener("change", listener);
}

export function EmailsShowcase({
	variants,
	lineCount,
}: {
	variants: ProviderVariant[];
	lineCount: number;
}) {
	const [selectedId, setSelectedId] = useState(variants[0]?.id ?? "");
	const selected =
		variants.find((variant) => variant.id === selectedId) ?? variants[0];
	const reduced = usePrefersReducedMotion();
	const codeRef = useRef<HTMLDivElement>(null);
	const changed = useRef(false);
	const stacked = useSyncExternalStore(
		subscribeStacked,
		() => window.matchMedia(STACKED_QUERY).matches,
		() => false,
	);

	useEffect(() => {
		if (!changed.current || reduced) return;
		const lines = codeRef.current?.querySelectorAll(".line.highlighted");
		if (!lines?.length) return;
		const controls = animate(
			lines,
			{ opacity: [0, 1], x: [-6, 0], filter: ["blur(3px)", "blur(0px)"] },
			{ duration: 0.28, ease: [0.22, 1, 0.36, 1] },
		);
		return () => controls.stop();
	}, [selectedId, reduced]);

	if (!selected) return null;

	return (
		<Frame title="Mail">
			<EmailsStage provider={selected.name} />
			<div className="grid border-t border-fd-border lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)]">
				<div className="flex flex-col gap-3 p-4 sm:p-5 lg:border-r lg:border-fd-border">
					<p
						id="emails-provider-label"
						className="text-sm text-fd-muted-foreground"
					>
						Send through
					</p>
					<ToggleGroup
						aria-labelledby="emails-provider-label"
						orientation={stacked ? "vertical" : "horizontal"}
						value={[selected.id]}
						onValueChange={(value) => {
							const next = value[0];
							if (typeof next !== "string" || next === selected.id) return;
							changed.current = true;
							setSelectedId(next);
						}}
						className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1"
					>
						{variants.map((variant) => {
							const pressed = variant.id === selected.id;
							return (
								<Toggle
									key={variant.id}
									value={variant.id}
									className={cn(
										"flex min-h-12 items-center justify-center gap-3 rounded-lg border px-3 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand lg:min-h-14 lg:justify-between lg:px-4",
										pressed
											? "border-brand/70 bg-brand/[0.07] text-fd-foreground"
											: "border-fd-border text-fd-muted-foreground hover:border-fd-foreground/25 hover:text-fd-foreground",
									)}
								>
									{variant.name}
									<span
										aria-hidden="true"
										translate="no"
										className={cn(
											"hidden font-mono text-xs lg:inline",
											pressed ? "text-brand-text" : "text-fd-muted-foreground",
										)}
									>
										{variant.fn}
									</span>
								</Toggle>
							);
						})}
					</ToggleGroup>
				</div>
				<div
					ref={codeRef}
					role="region"
					aria-label={`billing.ts with ${selected.name}`}
					className="code-window min-w-0 border-t border-fd-border bg-[#16161a] text-[#e1e4e8] lg:border-t-0"
				>
					<div className="flex h-11 items-center border-b border-white/10 px-4 font-mono text-xs text-white/60">
						billing.ts
					</div>
					<div
						tabIndex={0}
						translate="no"
						className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
						style={{ minHeight: `calc(${lineCount} * 1.7 * 0.8125rem + 2rem)` }}
						dangerouslySetInnerHTML={{ __html: selected.html }}
					/>
				</div>
			</div>
		</Frame>
	);
}
