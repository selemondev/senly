"use client";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { animate } from "motion/react";
import { useEffect, useRef, useState } from "react";

import {
	CodeWindowView,
	Frame,
	cn,
	usePrefersReducedMotion,
} from "@/components/landing/kit/client";

import { EmailsStage } from "./emails-stage";

export interface ProviderVariant {
	id: string;
	name: string;
	html: string;
}

export function EmailsShowcase({ variants }: { variants: ProviderVariant[] }) {
	const [selectedId, setSelectedId] = useState(variants[0]?.id ?? "");
	const selected =
		variants.find((variant) => variant.id === selectedId) ?? variants[0];
	const reduced = usePrefersReducedMotion();
	const codeRef = useRef<HTMLDivElement>(null);
	const changed = useRef(false);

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
		<div className="flex flex-col gap-4">
			<Frame title="Mail">
				<EmailsStage provider={selected.name} />
			</Frame>
			<div className="grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:items-stretch">
				<div className="flex flex-col gap-3 rounded-xl border border-fd-border bg-fd-card p-4">
					<p
						id="emails-provider-label"
						className="text-sm text-fd-muted-foreground"
					>
						Send through
					</p>
					<ToggleGroup
						aria-labelledby="emails-provider-label"
						value={[selected.id]}
						onValueChange={(value) => {
							const next = value[0];
							if (typeof next !== "string" || next === selected.id) return;
							changed.current = true;
							setSelectedId(next);
						}}
						className="grid flex-1 auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3"
					>
						{variants.map((variant) => {
							const pressed = variant.id === selected.id;
							return (
								<Toggle
									key={variant.id}
									value={variant.id}
									className={cn(
										"relative flex min-h-12 items-center justify-center rounded-lg border px-3 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
										pressed
											? "border-brand/70 bg-brand/[0.07] text-fd-foreground"
											: "border-fd-border text-fd-muted-foreground hover:border-fd-foreground/25 hover:text-fd-foreground",
									)}
								>
									{variant.name}
									<span
										aria-hidden="true"
										className={cn(
											"absolute top-1.5 right-1.5 size-1.5 rounded-full bg-brand transition-opacity duration-150",
											pressed ? "opacity-100" : "opacity-0",
										)}
									/>
								</Toggle>
							);
						})}
					</ToggleGroup>
				</div>
				<div ref={codeRef} className="min-w-0">
					<CodeWindowView
						label="Email adapter setup"
						files={[{ name: "billing.ts", html: selected.html }]}
					/>
				</div>
			</div>
		</div>
	);
}
