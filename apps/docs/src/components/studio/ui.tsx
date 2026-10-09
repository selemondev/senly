"use client";

import {
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useRef,
} from "react";

import { cn } from "@/components/landing/kit/cn";
import { usePrefersReducedMotion } from "@/components/landing/kit/use-playback";

import type { Money, Tone } from "./types";

const FOCUS_RING =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const ICONS = {
	menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
	search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.6 10.6 14 14",
	chevron: "M4.5 6.5 8 10l3.5-3.5",
	plus: "M8 3.5v9M3.5 8h9",
	close: "M4.5 4.5l7 7M11.5 4.5l-7 7",
	check: "M3.5 8.5 6.5 11.5 12.5 4.5",
	copy: "M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2",
	retry: "M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 2.5v2.8H9.7",
	download: "M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10",
	play: "M5 3.5v9l7-4.5z",
	users:
		"M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M11 2.7a2.5 2.5 0 0 1 0 4.6M12.5 9.7c1.2.5 2 1.8 2 3.8",
	refresh:
		"M2.5 8a5.5 5.5 0 0 1 9.4-3.9M13.5 8a5.5 5.5 0 0 1-9.4 3.9M12 1.8v2.5H9.5M4 14.2v-2.5h2.5",
	file: "M3.5 1.5H9l3.5 3.5v9.5h-9zM9 1.5V5h3.5",
	gauge: "M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5l2.5-3.5",
	zap: "M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z",
	webhook:
		"M9.75 4a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0ZM5.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0ZM13.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0ZM7.2 5.6 4.8 10.4M8.8 5.6l2.4 4.8M5.75 12h4.5",
	history: "M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5V5H5M8 5v3l2 1.5",
	grid: "M2.5 2.5h11v11h-11zM2.5 6.5h11M2.5 10h11M6.5 6.5v7",
	terminal: "M2.5 3h11v10h-11zM5 6.5 7 8.5 5 10.5M8.5 10.5H11",
	"arrow-right": "M3 8h10M9 4l4 4-4 4",
	external: "M9.5 2.5h4v4M13.5 2.5 8 8M11.5 9.5v4h-9v-9h4",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({
	name,
	className,
}: {
	name: IconName;
	className?: string;
}) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			className={cn("size-3 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={ICONS[name]} />
		</svg>
	);
}

export function ViewHeader({
	title,
	tabs,
	activeTab = 0,
	onTab,
	tabsId,
	children,
}: {
	title: string;
	tabs?: readonly string[];
	activeTab?: number;
	onTab?: (index: number) => void;
	tabsId?: string;
	children?: ReactNode;
}) {
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

	const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (tabs === undefined || onTab === undefined) return;
		const last = tabs.length - 1;
		const next =
			event.key === "ArrowRight"
				? activeTab === last
					? 0
					: activeTab + 1
				: event.key === "ArrowLeft"
					? activeTab === 0
						? last
						: activeTab - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		onTab(next);
		tabRefs.current[next]?.focus();
	};

	return (
		<div className="flex min-h-11 shrink-0 flex-wrap content-center items-center gap-x-2 gap-y-1.5 px-3 py-1.5">
			<h3 className="min-w-0 truncate text-[13px] font-semibold">{title}</h3>
			{tabs ? (
				<div
					role="tablist"
					aria-label={title}
					className="flex gap-0.5 rounded-md bg-fd-muted p-0.5 text-[10.5px]"
				>
					{tabs.map((tab, index) => {
						const selected = index === activeTab;
						return (
							<button
								key={tab}
								ref={(node) => {
									tabRefs.current[index] = node;
								}}
								type="button"
								role="tab"
								id={tabsId === undefined ? undefined : `${tabsId}-tab-${index}`}
								aria-controls={
									tabsId === undefined ? undefined : `${tabsId}-panel`
								}
								aria-selected={selected}
								tabIndex={selected ? 0 : -1}
								disabled={onTab === undefined && !selected}
								title={
									onTab === undefined && !selected
										? "Not part of this demo"
										: undefined
								}
								onClick={() => onTab?.(index)}
								onKeyDown={onTabKeyDown}
								className={cn(
									"h-6 min-w-6 rounded border px-1.5 whitespace-nowrap motion-safe:transition-colors",
									FOCUS_RING,
									selected
										? "border-fd-border bg-fd-card text-fd-foreground"
										: "border-transparent text-fd-muted-foreground hover:text-fd-foreground",
								)}
							>
								{tab}
							</button>
						);
					})}
				</div>
			) : null}
			<div className="ml-auto flex max-w-full min-w-0 items-center gap-1.5">
				{children}
			</div>
		</div>
	);
}

const BUTTON_VARIANTS = {
	default: "border-fd-border bg-fd-card text-fd-foreground hover:bg-fd-muted",
	primary:
		"border-transparent bg-[var(--senly-color-primary)] text-[var(--senly-color-primary-foreground)] hover:bg-[var(--senly-color-primary-hover)]",
	ghost:
		"border-transparent bg-transparent text-fd-muted-foreground hover:bg-fd-muted hover:text-fd-foreground",
} as const;

export function Button({
	children,
	onClick,
	variant = "default",
	size = "sm",
	label,
	disabled = false,
	type = "button",
	className,
	ref,
}: {
	children: ReactNode;
	onClick?: () => void;
	variant?: keyof typeof BUTTON_VARIANTS;
	size?: "sm" | "icon";
	label?: string;
	disabled?: boolean;
	type?: "button" | "submit";
	className?: string;
} & { ref?: Ref<HTMLButtonElement> }) {
	return (
		<button
			ref={ref}
			type={type}
			onClick={onClick}
			disabled={disabled}
			aria-label={label}
			data-brand={variant === "primary" ? "fill" : undefined}
			className={cn(
				"inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-md border text-[10.5px] whitespace-nowrap motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-50",
				FOCUS_RING,
				size === "icon" ? "w-6" : "px-2",
				BUTTON_VARIANTS[variant],
				className,
			)}
		>
			{children}
		</button>
	);
}

const TONES = {
	success:
		"bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]",
	warning:
		"bg-[var(--senly-color-warning-subtle)] text-[var(--senly-color-warning-subtle-foreground)]",
	danger:
		"bg-[var(--senly-color-destructive-subtle)] text-[var(--senly-color-destructive-subtle-foreground)]",
	neutral: "bg-fd-muted text-fd-muted-foreground",
	info: "bg-[var(--senly-color-brand)]/10 text-[var(--senly-color-brand-emphasis)]",
} as const satisfies Record<Tone, string>;

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
	return (
		<span
			className={cn(
				"inline-flex h-[18px] items-center rounded px-1.5 text-[10px] font-medium whitespace-nowrap",
				TONES[tone],
			)}
		>
			{children}
		</span>
	);
}

export function Kbd({ children }: { children: ReactNode }) {
	return (
		<kbd className="inline-grid h-4 min-w-4 place-items-center rounded bg-fd-muted px-1 font-mono text-[9.5px] text-fd-muted-foreground">
			{children}
		</kbd>
	);
}

export function Mono({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return <span className={cn("font-mono", className)}>{children}</span>;
}

export function Muted({ children }: { children: ReactNode }) {
	return <span className="text-fd-muted-foreground">{children}</span>;
}

export interface TableColumn {
	label: string;
	className?: string;
	mono?: boolean;
}

const INTERACTIVE = "a, button, input, select, textarea, [role='button']";

export function DataTable({
	caption,
	columns,
	rows,
	onOpen,
	openLabel,
	selected,
	className,
}: {
	caption: string;
	columns: readonly TableColumn[];
	rows: readonly (readonly ReactNode[])[];
	onOpen?: (index: number) => void;
	openLabel?: (index: number) => string;
	selected?: number;
	className?: string;
}) {
	const onRowClick = (
		event: MouseEvent<HTMLTableRowElement>,
		index: number,
	) => {
		if (onOpen === undefined) return;
		// Controls inside a cell (links, the open button itself) handle their own clicks.
		const target = event.target;
		if (target instanceof Element && target.closest(INTERACTIVE) !== null) {
			return;
		}
		onOpen(index);
	};

	return (
		<div
			className={cn(
				"overflow-auto rounded-lg border border-fd-border",
				className,
			)}
		>
			<table className="w-full border-collapse text-left text-[10.5px]">
				<caption className="sr-only">{caption}</caption>
				<thead className="bg-fd-muted/50 text-[10px] text-fd-muted-foreground">
					<tr>
						{columns.map((column) => (
							<th
								key={column.label}
								scope="col"
								className={cn(
									"h-7 px-2.5 font-normal whitespace-nowrap",
									column.className,
								)}
							>
								{column.label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, rowIndex) => (
						<tr
							key={rowIndex}
							aria-selected={
								selected === undefined ? undefined : selected === rowIndex
							}
							onClick={
								onOpen === undefined
									? undefined
									: (event) => onRowClick(event, rowIndex)
							}
							className={cn(
								"border-t border-fd-border aria-selected:bg-fd-accent aria-selected:text-fd-accent-foreground",
								onOpen !== undefined &&
									"cursor-pointer hover:bg-fd-muted/40 motion-safe:transition-colors",
							)}
						>
							{row.map((cell, cellIndex) => (
								<td
									key={cellIndex}
									className={cn(
										"h-7 px-2.5 whitespace-nowrap",
										columns[cellIndex]?.mono && "font-mono",
										columns[cellIndex]?.className,
									)}
								>
									{cellIndex === 0 && onOpen !== undefined ? (
										<button
											type="button"
											aria-label={openLabel?.(rowIndex)}
											onClick={() => onOpen(rowIndex)}
											className={cn(
												"-mx-1 inline-flex min-h-6 items-center rounded-sm px-1 text-left underline-offset-2 hover:underline",
												FOCUS_RING,
											)}
										>
											{cell}
										</button>
									) : (
										cell
									)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const JSON_TOKEN =
	/("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

function highlightJson(code: string): ReactNode[] {
	const parts: ReactNode[] = [];
	let cursor = 0;
	for (const match of code.matchAll(JSON_TOKEN)) {
		const start = match.index ?? 0;
		if (start > cursor) parts.push(code.slice(cursor, start));
		const [text, string, colon, number, word] = match;
		if (string !== undefined) {
			parts.push(
				<span
					key={start}
					className={
						colon === undefined
							? "text-[var(--senly-color-brand-emphasis)]"
							: "text-fd-foreground"
					}
				>
					{string}
				</span>,
			);
			if (colon !== undefined) parts.push(colon);
		} else if (number !== undefined || word !== undefined) {
			parts.push(
				<span key={start} className="font-medium text-fd-muted-foreground">
					{text}
				</span>,
			);
		}
		cursor = start + text.length;
	}
	if (cursor < code.length) parts.push(code.slice(cursor));
	return parts;
}

export function JsonBlock({
	code,
	className,
}: {
	code: string;
	className?: string;
}) {
	return (
		<pre
			tabIndex={0}
			className={cn(
				"overflow-auto rounded-md border border-fd-border bg-fd-muted/40 p-2.5 font-mono text-[10.5px] leading-relaxed text-fd-muted-foreground",
				FOCUS_RING,
				className,
			)}
		>
			<code>{highlightJson(code)}</code>
		</pre>
	);
}

/** Keeps the type prefix and the first and last four characters, as real Studio does. */
export function shortId(id: string): string {
	const underscore = id.indexOf("_");
	const prefix = underscore === -1 ? "" : id.slice(0, underscore + 1);
	const rest = underscore === -1 ? id : id.slice(underscore + 1);
	if (rest.length <= 8) return id;
	return `${prefix}${rest.slice(0, 4)}…${rest.slice(-4)}`;
}

const MAJOR_UNITS = new Intl.NumberFormat("en-US", {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

export function formatMoney(money: Money): string {
	return `${money.currency} ${MAJOR_UNITS.format(money.amount / 100)}`;
}

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** Formats in UTC by hand so the static render and the browser print the same text. */
export function formatTime(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	const month = MONTHS[date.getUTCMonth()] ?? "";
	return `${month} ${date.getUTCDate()}, ${twoDigits(date.getUTCHours())}:${twoDigits(date.getUTCMinutes())}`;
}

/** Simulates server latency; with reduced motion the work runs at once. Pending timers die with the component. */
export function useLatency(): (ms: number, run: () => void) => void {
	const reduced = usePrefersReducedMotion();
	const timers = useRef(new Set<number>());

	useEffect(() => {
		const pending = timers.current;
		return () => {
			for (const timer of pending) window.clearTimeout(timer);
			pending.clear();
		};
	}, []);

	return useCallback(
		(ms: number, run: () => void) => {
			if (reduced || ms <= 0) {
				run();
				return;
			}
			const timer = window.setTimeout(() => {
				timers.current.delete(timer);
				run();
			}, ms);
			timers.current.add(timer);
		},
		[reduced],
	);
}
