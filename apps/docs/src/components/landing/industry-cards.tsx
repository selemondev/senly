"use client";

import { Button } from "@senly/ui/react/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@senly/ui/react/dialog";
import { ArrowUpRight, Maximize } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { usePlayback } from "./kit/use-playback";
import { usageExamples, usageSample } from "./usage-examples";

import "./industry-cards.css";

const ingestionDocs = {
	LLMStrategy: "/docs/ingestion/llm",
	CounterStrategy: "/docs/ingestion/hardware#counter",
	DeltaStrategy: "/docs/ingestion/hardware#delta",
	MQTT: "/docs/ingestion/mqtt",
	"Meter events API": "/docs/metering#recording-and-querying-usage",
};

type Example = (typeof usageExamples)[number];

function Breakdown({
	example,
	sample,
}: {
	example: Example;
	sample: ReturnType<typeof usageSample>;
}) {
	return (
		<DialogContent className="industry-dialog" data-art={example.art}>
			<div className="industry-art">
				<svg aria-hidden="true" viewBox="0 0 360 270" fill="none">
					<use href={`#industry-${example.art}`} />
				</svg>
			</div>
			<DialogHeader>
				<DialogTitle>{example.label}</DialogTitle>
				<DialogDescription>{example.description}</DialogDescription>
			</DialogHeader>
			<dl className="industry-breakdown">
				<div>
					<dt>Ingestion</dt>
					<dd>
						<a href={ingestionDocs[example.ingestion]}>
							{example.ingestion} <ArrowUpRight size={14} aria-hidden="true" />
						</a>
					</dd>
				</div>
				<div>
					<dt>Meter event</dt>
					<dd>
						<code translate="no">{example.event}</code>
					</dd>
				</div>
				<div>
					<dt>Meter · {example.meter}</dt>
					<dd>{sample.metric}</dd>
				</div>
				<div>
					<dt>Unit price</dt>
					<dd>{sample.price}</dd>
				</div>
				{"packSize" in example && (
					<div>
						<dt>Rounded up</dt>
						<dd>{sample.quantity}</dd>
					</div>
				)}
				<div className="industry-total">
					<dt>Invoice line</dt>
					<dd>{sample.total} USD</dd>
				</div>
				<div>
					<dt>Payment</dt>
					<dd>USDC on Base</dd>
				</div>
				<div>
					<dt>Webhook</dt>
					<dd>
						<code translate="no">invoice.paid</code>
					</dd>
				</div>
			</dl>
		</DialogContent>
	);
}

function IndustryCard({
	example,
	children,
	reduced,
}: {
	example: Example;
	children: ReactNode;
	reduced: boolean;
}) {
	const [tick, setTick] = useState(0);
	const [open, setOpen] = useState(false);
	const sample = usageSample(example, tick);
	return (
		<article className="industry-card" data-art={example.art} data-open={open}>
			<header>
				<div className="flex items-start justify-between gap-3">
					<h3 className="font-display text-2xl font-medium tracking-tight text-balance">
						{example.label}
					</h3>
					<Dialog open={open} onOpenChange={setOpen}>
						<DialogTrigger
							render={<Button variant="outline" size="icon" />}
							aria-label={`See billing example for ${example.label}`}
						>
							<Maximize aria-hidden="true" />
						</DialogTrigger>
						<Breakdown example={example} sample={sample} />
					</Dialog>
				</div>
				<p className="mt-2 text-base text-pretty text-fd-muted-foreground">
					{example.possibilities}
				</p>
			</header>
			{children}
			<div className="industry-flow">
				<span>{sample.metric}</span>
				<span className="industry-path" aria-hidden="true">
					{!reduced && (
						<span onAnimationIteration={() => setTick((t) => t + 1)} />
					)}
				</span>
				<img src="/logo-mark.svg" width={20} height={14} alt="Senly" />
				<span>{sample.total}</span>
			</div>
		</article>
	);
}

export function IndustryCards({ art }: { art: ReactNode[] }) {
	const ref = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(ref);

	useEffect(() => {
		const grid = ref.current;
		if (!grid || reduced || !active) return;
		const observer = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				entry.target.toggleAttribute("data-visible", entry.isIntersecting);
			}
		});
		for (const card of grid.children) observer.observe(card);
		return () => observer.disconnect();
	}, [active, reduced]);

	return (
		<>
			<div
				ref={ref}
				className="industries grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
				data-playing={active && !reduced}
			>
				{usageExamples.map((example, i) => (
					<IndustryCard key={example.event} example={example} reduced={reduced}>
						{art[i]}
					</IndustryCard>
				))}
			</div>
			<p className="mt-5 text-center text-sm text-fd-muted-foreground">
				Example prices in USD
			</p>
		</>
	);
}
