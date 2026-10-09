"use client";

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { cn } from "./cn";
import type { CommandToken, HighlightedCommand } from "./highlight";
import {
	DEFAULT_MANAGER,
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
	usePackageManager,
} from "./package-manager";
import { PackageManagerLogo } from "./package-manager-logo";
import { usePrefersReducedMotion } from "./use-playback";
import { useSwap } from "./use-swap";

import "./command-chip.css";

type CopyState = "idle" | "copied" | "failed";

/** How long each package stays up when `install` lists several. */
const CYCLE_MS = 2600;

/** A package for the add command; `color` tints the part that differs when several take turns. */
export interface InstallPackage {
	name: string;
	color?: string;
}

export type CommandChipProps = {
	/** Shown until the visitor picks a package manager from the logo menu. */
	defaultManager?: PackageManager;
	label?: string;
} & (
	| {
			/** The command for each package manager, e.g. from `highlightRunCommands`. */
			run: Readonly<Record<PackageManager, HighlightedCommand>>;
			install?: never;
			stemTokens?: never;
	  }
	| {
			/**
			 * Packages for the add command. Several take turns (e.g. one per framework); hover and focus
			 * hold the current one so Copy copies it.
			 */
			install: readonly InstallPackage[];
			/**
			 * The fixed start of the command (e.g. `bun add @senly/`) as highlighted tokens per package
			 * manager; plain text when omitted.
			 */
			stemTokens?: Readonly<Record<PackageManager, readonly CommandToken[]>>;
			run?: never;
	  }
);

function commonPrefix(values: readonly string[]) {
	const [first = ""] = values;
	let end = first.length;
	for (const value of values) {
		while (end > 0 && !value.startsWith(first.slice(0, end))) end -= 1;
	}
	return first.slice(0, end);
}

function Tokens({ tokens }: { tokens: readonly CommandToken[] }) {
	return tokens.map((token, at) => (
		<span
			key={at}
			style={{ color: `light-dark(${token.light}, ${token.dark})` }}
		>
			{token.content}
		</span>
	));
}

/** Marks one of the pre-hydration copies that app.css shows only for the stored (or default) manager. */
function variant(item: PackageManager, fallback: PackageManager) {
	return {
		"data-pm-variant": item,
		"data-default": item === fallback ? "" : undefined,
	};
}

function SwapLine({
	manager,
	render,
}: {
	manager: PackageManager;
	render: (item: PackageManager) => ReactNode;
}) {
	const { shown, leaving, phase } = useSwap(manager, (a, b) => a === b);
	return (
		<>
			{/* Out of flow, so the chip takes the new command's width at once instead of after the fade. */}
			{leaving ? (
				<span
					aria-hidden="true"
					className="code-leaving absolute inset-0 truncate [grid-area:1/1]"
				>
					{render(leaving)}
				</span>
			) : null}
			<span data-phase={phase} className="code-swap truncate [grid-area:1/1]">
				{render(shown)}
			</span>
		</>
	);
}

export function CommandChip(props: CommandChipProps) {
	const fallback = props.defaultManager ?? DEFAULT_MANAGER;
	const [manager, setManager, settled] = usePackageManager(fallback);
	const reduced = usePrefersReducedMotion();
	const packages = props.install;
	const cycles = packages !== undefined && packages.length > 1;
	const [index, setIndex] = useState(0);
	const [held, setHeld] = useState(false);
	const current = packages === undefined ? 0 : index % packages.length;
	const pkg = packages?.[current]?.name ?? "";
	const lineFor = (item: PackageManager) =>
		props.run === undefined ? (
			installCommand(item, pkg)
		) : (
			<Tokens tokens={props.run[item].tokens} />
		);
	const command =
		props.run === undefined
			? installCommand(manager, pkg)
			: props.run[manager].text;
	const label =
		props.label ??
		(props.run === undefined ? "Copy install command" : "Copy command");
	const [state, setState] = useState<CopyState>("idle");
	// Only the part that differs between packages rolls; the rest of the command stays put.
	const stem = cycles ? commonPrefix(packages.map((entry) => entry.name)) : "";
	const stemFor = (item: PackageManager) =>
		props.stemTokens ? (
			<Tokens tokens={props.stemTokens[item]} />
		) : (
			installCommand(item, stem)
		);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => () => clearTimeout(timer.current), []);

	useEffect(() => {
		if (!cycles || held || reduced) return;
		const id = setInterval(() => setIndex((value) => value + 1), CYCLE_MS);
		return () => clearInterval(id);
	}, [cycles, held, reduced]);

	async function copy() {
		clearTimeout(timer.current);
		try {
			await navigator.clipboard.writeText(command);
			setState("copied");
		} catch {
			setState("failed");
		}
		timer.current = setTimeout(() => setState("idle"), 2000);
	}

	return (
		<div
			onPointerEnter={() => setHeld(true)}
			onPointerLeave={() => setHeld(false)}
			onFocus={() => setHeld(true)}
			onBlur={() => setHeld(false)}
			className="inline-flex max-w-full items-center gap-1 rounded-lg border border-fd-border bg-fd-card py-0 pl-4 font-mono text-sm text-fd-foreground"
		>
			<Select
				value={manager}
				onValueChange={(next) => {
					if (next) setManager(next);
				}}
			>
				<SelectTrigger
					aria-label="Package manager"
					className="command-chip__picker"
				>
					<SelectValue>
						{(value: PackageManager) =>
							settled ? (
								<PackageManagerLogo manager={value} />
							) : (
								PACKAGE_MANAGERS.map((item) => (
									<PackageManagerLogo
										key={item}
										manager={item}
										{...variant(item, fallback)}
									/>
								))
							)
						}
					</SelectValue>
				</SelectTrigger>
				<SelectContent className="command-chip__menu">
					{PACKAGE_MANAGERS.map((item) => (
						<SelectItem
							key={item}
							value={item}
							className="command-chip__option"
						>
							<PackageManagerLogo manager={item} />
							{item}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{cycles ? (
				<code className="min-w-0 truncate px-1">
					{settled
						? stemFor(manager)
						: PACKAGE_MANAGERS.map((item) => (
								<span key={item} {...variant(item, fallback)}>
									{stemFor(item)}
								</span>
							))}
					{/* Every name shares one cell, so the widest holds the width and the next rolls up from below. */}
					<span className="inline-grid justify-items-start overflow-hidden text-left align-bottom">
						{packages.map((entry, entryIndex) => {
							const offset =
								(entryIndex - current + packages.length) % packages.length;
							return (
								<span
									key={entry.name}
									aria-hidden={offset === 0 ? undefined : true}
									style={{ color: entry.color }}
									className={cn(
										"[grid-area:1/1] transition-[translate,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
										offset === 0
											? "translate-y-0 opacity-100"
											: offset === packages.length - 1
												? "-translate-y-full opacity-0"
												: "translate-y-full opacity-0",
									)}
								>
									{entry.name.slice(stem.length)}
								</span>
							);
						})}
					</span>
				</code>
			) : (
				<code className="relative grid min-w-0 px-1">
					{settled ? (
						<SwapLine manager={manager} render={lineFor} />
					) : (
						PACKAGE_MANAGERS.map((item) => (
							<span
								key={item}
								{...variant(item, fallback)}
								className="truncate [grid-area:1/1]"
							>
								{lineFor(item)}
							</span>
						))
					)}
				</code>
			)}
			<button
				type="button"
				onClick={copy}
				aria-label={`${label}: ${command}`}
				className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-fd-muted-foreground transition-colors hover:text-fd-foreground"
			>
				{state === "copied" ? (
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
			<span role="status" aria-live="polite" className="sr-only">
				{state === "copied"
					? "Copied"
					: state === "failed"
						? "Copy failed"
						: ""}
			</span>
		</div>
	);
}
