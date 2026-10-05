"use client";

import { useEffect, useRef, useState } from "react";

import { installCommand, usePackageManager } from "./package-manager";
import { PackageManagerLogo } from "./package-manager-logo";
import { useSwap } from "./use-swap";

type CopyState = "idle" | "copied" | "failed";

export type CommandChipProps =
	| { command: string; install?: never; label?: string }
	/** Package name; renders the add command for the visitor's chosen package manager. */
	| { install: string; command?: never; label?: string };

export function CommandChip(props: CommandChipProps) {
	const [manager] = usePackageManager();
	const command =
		props.install === undefined
			? props.command
			: installCommand(manager, props.install);
	const label =
		props.label ??
		(props.install === undefined ? "Copy command" : "Copy install command");
	const [state, setState] = useState<CopyState>("idle");
	const { shown, leaving, phase } = useSwap(command, (a, b) => a === b);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => () => clearTimeout(timer.current), []);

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
		<div className="inline-flex max-w-full items-center gap-1 rounded-lg border border-fd-border bg-fd-card py-0 pl-4 font-mono text-sm text-fd-foreground">
			{props.install === undefined ? (
				<span
					aria-hidden="true"
					className="select-none text-fd-muted-foreground"
				>
					$
				</span>
			) : (
				<PackageManagerLogo manager={manager} />
			)}
			<code className="grid min-w-0 px-1">
				{leaving ? (
					<span
						aria-hidden="true"
						className="code-leaving [grid-area:1/1] truncate"
					>
						{leaving}
					</span>
				) : null}
				<span data-phase={phase} className="code-swap [grid-area:1/1] truncate">
					{shown}
				</span>
			</code>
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
