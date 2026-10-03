"use client";

import {
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
	type KeyboardEvent,
} from "react";

import { cn } from "@/components/landing/kit/client";

const MANAGERS = [
	{ id: "npm", command: "npm i @senly/core" },
	{ id: "pnpm", command: "pnpm add @senly/core" },
	{ id: "yarn", command: "yarn add @senly/core" },
	{ id: "bun", command: "bun add @senly/core" },
] as const;

type Manager = (typeof MANAGERS)[number]["id"];

const STORAGE_KEY = "senly-pm";
const CHANGE_EVENT = "senly-pm-change";

function readManager(): Manager {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return MANAGERS.find((item) => item.id === stored)?.id ?? "npm";
	} catch {
		return "npm";
	}
}

function subscribe(listener: () => void) {
	window.addEventListener("storage", listener);
	window.addEventListener(CHANGE_EVENT, listener);
	return () => {
		window.removeEventListener("storage", listener);
		window.removeEventListener(CHANGE_EVENT, listener);
	};
}

function storeManager(manager: Manager) {
	try {
		localStorage.setItem(STORAGE_KEY, manager);
	} catch {}
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

type CopyState = "idle" | "copied" | "failed";

export function InstallTabs({ className }: { className?: string }) {
	const baseId = useId();
	const manager = useSyncExternalStore(subscribe, readManager, () => "npm");
	const current = Math.max(
		0,
		MANAGERS.findIndex((item) => item.id === manager),
	);
	const { id: currentId, command } = MANAGERS[current] ?? MANAGERS[0];
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const [copy, setCopy] = useState<CopyState>("idle");
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => () => clearTimeout(timer.current), []);

	function select(index: number) {
		const item = MANAGERS[index];
		if (!item) return;
		storeManager(item.id);
		tabRefs.current[index]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = MANAGERS.length - 1;
		const next =
			event.key === "ArrowRight"
				? current === last
					? 0
					: current + 1
				: event.key === "ArrowLeft"
					? current === 0
						? last
						: current - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		select(next);
	}

	async function copyCommand() {
		clearTimeout(timer.current);
		setCopy("copied");
		timer.current = setTimeout(() => setCopy("idle"), 2000);
		try {
			await navigator.clipboard.writeText(command);
		} catch {
			clearTimeout(timer.current);
			setCopy("failed");
			timer.current = setTimeout(() => setCopy("idle"), 2000);
		}
	}

	return (
		<div
			className={cn(
				"w-full max-w-md overflow-hidden rounded-xl border border-fd-border bg-fd-card/60 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)] backdrop-blur-sm",
				className,
			)}
		>
			<div
				role="tablist"
				aria-label="Package manager"
				onKeyDown={onKeyDown}
				className="flex items-stretch gap-0.5 border-b border-fd-border px-1.5"
			>
				{MANAGERS.map((item, index) => {
					const selected = index === current;
					return (
						<button
							key={item.id}
							ref={(node) => {
								tabRefs.current[index] = node;
							}}
							id={`${baseId}-tab-${item.id}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel`}
							tabIndex={selected ? 0 : -1}
							onClick={() => storeManager(item.id)}
							className={cn(
								"relative inline-flex min-h-11 min-w-11 items-center justify-center px-2.5 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand",
								selected
									? "text-fd-foreground"
									: "text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							{item.id}
							{selected ? (
								<span
									aria-hidden="true"
									className="absolute inset-x-2 -bottom-px h-px bg-brand"
								/>
							) : null}
						</button>
					);
				})}
			</div>
			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${currentId}`}
				className="flex items-center gap-2 py-0.5 pr-0.5 pl-4 font-mono text-sm"
			>
				<span
					aria-hidden="true"
					className="select-none text-fd-muted-foreground"
				>
					$
				</span>
				<code className="min-w-0 flex-1 truncate text-fd-foreground">
					{command}
				</code>
				<button
					type="button"
					onClick={copyCommand}
					aria-label={`Copy command: ${command}`}
					className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-foreground focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand"
				>
					{copy === "copied" ? (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className="size-4 text-brand-text"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M3 8.5l3 3 7-7" />
						</svg>
					) : (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className="size-4"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinejoin="round"
						>
							<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
							<path d="M3 10.5V3.5A1 1 0 0 1 4 2.5h6.5" strokeLinecap="round" />
						</svg>
					)}
				</button>
			</div>
			<span role="status" aria-live="polite" className="sr-only">
				{copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed" : ""}
			</span>
		</div>
	);
}
