"use client";

import callsSource from "@snippets/billing-calls.ts?raw";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

import { CheckIcon } from "./ui";

const IMPORTS = Array.from(
	callsSource.matchAll(/^import \{ ([\w, ]+) \} from "(?!\.)[^"]+";$/gm),
	([line, names = ""]) => ({ line, names: names.split(/,\s*/) }),
);

/**
 * Each `await billing.…(…);` statement of snippets/billing-calls.ts, collapsed to one line,
 * in file order, preceded by the package imports it uses so every identifier has a visible origin.
 */
export const BILLING_CALLS = Array.from(
	callsSource.matchAll(/await billing\.[\s\S]*?\);/g),
	([statement]) => {
		const call = statement
			.split("\n")
			.map((line) => line.trim())
			.join(" ")
			.replace(/,\s*([}\]])/g, " $1");
		const used = IMPORTS.filter(({ names }) =>
			names.some((name) => new RegExp(`\\b${name}\\.`).test(call)),
		).map(({ line }) => line);
		return [...used, call].join("\n");
	},
);

const TOKEN =
	/("[^"]*")|\b(await|import|from)\b|\b(billing)\b|(\.[a-zA-Z]+)(?=\()|\b(\d+)\b|([a-z_]+)(?=:)/g;

type Part = { text: string; tone: string };

function tokenize(code: string): Part[] {
	const parts: Part[] = [];
	let last = 0;
	for (const match of code.matchAll(TOKEN)) {
		const index = match.index ?? 0;
		if (index > last)
			parts.push({ text: code.slice(last, index), tone: "text-white/70" });
		const tone = match[1]
			? "text-[#9ecbff]"
			: match[2]
				? "text-[#f97583]"
				: match[3]
					? "text-white"
					: match[4]
						? "text-[#ffab70]"
						: match[5]
							? "text-[#79b8ff]"
							: "text-[#b392f0]";
		parts.push({ text: match[0], tone });
		last = index + match[0].length;
	}
	if (last < code.length)
		parts.push({ text: code.slice(last), tone: "text-white/70" });
	return parts;
}

function Code({ parts, limit }: { parts: Part[]; limit: number }) {
	let left = limit;
	return parts.map((part, index) => {
		if (left <= 0) return null;
		const text = part.text.slice(0, left);
		left -= text.length;
		return (
			<span key={index} className={part.tone}>
				{text}
			</span>
		);
	});
}

const CHARS_PER_TICK = 3;
const TICK_MS = 30;

export function CallChip({ code }: { code: string }) {
	const ref = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(ref);
	const [typed, setTyped] = useState<number | null>(null);
	const parts = tokenize(code);
	const shown = reduced || typed === null ? code.length : typed;
	const done = shown >= code.length;

	useLayoutEffect(() => {
		if (active && !reduced && typed === null) setTyped(0);
	}, [active, reduced, typed]);

	useEffect(() => {
		if (!active || reduced || typed === null || typed >= code.length) return;
		const timer = window.setTimeout(
			() =>
				setTyped((value) =>
					Math.min((value ?? 0) + CHARS_PER_TICK, code.length),
				),
			TICK_MS,
		);
		return () => window.clearTimeout(timer);
	}, [active, reduced, typed, code.length]);

	return (
		<div
			ref={ref}
			className="flex min-h-11 items-start gap-3 rounded-xl border border-white/10 bg-[#0e0e11] px-3.5 py-3 font-mono text-[12px] leading-[18px] shadow-[inset_0_1px_0_rgb(255_255_255/0.05)] sm:text-[12.5px]"
		>
			<span aria-hidden="true" className="select-none text-brand">
				›
			</span>
			<code className="relative grid min-w-0 flex-1 break-words whitespace-pre-wrap">
				<span className="sr-only">{code}</span>
				{BILLING_CALLS.map((call) => (
					<span
						key={call}
						aria-hidden="true"
						className="invisible col-start-1 row-start-1"
					>
						{call}
					</span>
				))}
				<span aria-hidden="true" className="col-start-1 row-start-1">
					<Code parts={parts} limit={shown} />
					{!done ? (
						<span className="ml-px inline-block h-[14px] w-[7px] translate-y-[2px] bg-brand/80" />
					) : null}
				</span>
			</code>
			<motion.span
				aria-hidden="true"
				className={cn(
					"grid size-[18px] shrink-0 place-items-center rounded-full bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]",
				)}
				initial={false}
				animate={{ opacity: done ? 1 : 0, scale: done ? 1 : 0.6 }}
				transition={
					reduced
						? { duration: 0 }
						: { type: "spring", stiffness: 520, damping: 30 }
				}
			>
				<CheckIcon className="size-3" />
			</motion.span>
		</div>
	);
}
