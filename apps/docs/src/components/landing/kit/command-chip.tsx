"use client";

import { CopyButton } from "@senly/ui/react/copy-button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "./cn";
import type { CommandToken, HighlightedCommand } from "./highlight";
import { PACKAGE_MANAGER_CHOICE } from "./install-command";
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

const CYCLE_MS = 2600;

export interface InstallPackage {
	name: string;
	color?: string;
}

export type CommandChipProps = {
	defaultManager?: PackageManager;
	label?: string;
} & (
	| {
			run: Readonly<Record<PackageManager, HighlightedCommand>>;
			install?: never;
			stemTokens?: never;
	  }
	| {
			install: readonly InstallPackage[];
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
			{leaving ? (
				<span
					aria-hidden="true"
					className="code-leaving absolute inset-0 whitespace-pre-wrap [overflow-wrap:anywhere] [grid-area:1/1]"
				>
					{render(leaving)}
				</span>
			) : null}
			<span
				data-phase={phase}
				className="code-swap whitespace-pre-wrap [overflow-wrap:anywhere] [grid-area:1/1]"
			>
				{render(shown)}
			</span>
		</>
	);
}

export function PackageManagerPicker({
	manager,
	setManager,
	label = "Package manager",
	compact = false,
	settled = true,
	fallback = DEFAULT_MANAGER,
}: {
	manager: PackageManager;
	setManager: (manager: PackageManager) => void;
	label?: string;
	compact?: boolean;
	settled?: boolean;
	fallback?: PackageManager;
}) {
	return (
		<Select
			value={manager}
			onValueChange={(next) => {
				if (next) setManager(next);
			}}
		>
			<SelectTrigger
				aria-label={label}
				className={compact ? "command-chip__picker" : undefined}
			>
				<SelectValue>
					{(value: PackageManager) =>
						!compact ? (
							<span className="inline-flex items-center gap-2">
								<PackageManagerLogo manager={value} />
								{value}
							</span>
						) : settled ? (
							<PackageManagerLogo manager={value} />
						) : (
							PACKAGE_MANAGERS.map((item) => (
								<PackageManagerLogo
									key={item}
									manager={item}
									{...PACKAGE_MANAGER_CHOICE.variant(item, fallback)}
								/>
							))
						)
					}
				</SelectValue>
			</SelectTrigger>
			<SelectContent
				align={compact ? "start" : "end"}
				className="command-chip__menu"
			>
				{PACKAGE_MANAGERS.map((item) => (
					<SelectItem key={item} value={item} className="command-chip__option">
						<PackageManagerLogo manager={item} />
						{item}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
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

	const stem = cycles ? commonPrefix(packages.map((entry) => entry.name)) : "";
	const stemFor = (item: PackageManager) =>
		props.stemTokens ? (
			<Tokens tokens={props.stemTokens[item]} />
		) : (
			installCommand(item, stem)
		);

	useEffect(() => {
		if (!cycles || held || reduced) return;
		const id = setInterval(() => setIndex((value) => value + 1), CYCLE_MS);
		return () => clearInterval(id);
	}, [cycles, held, reduced]);

	return (
		<div
			onPointerEnter={() => setHeld(true)}
			onPointerLeave={() => setHeld(false)}
			onFocus={() => setHeld(true)}
			onBlur={() => setHeld(false)}
			className="inline-flex max-w-full items-center gap-1 rounded-lg border border-fd-border bg-fd-card py-1.5 pl-3 pr-1.5 font-mono text-(length:--senly-text-sm) sm:pl-4 sm:pr-2 sm:text-sm text-fd-foreground"
		>
			<PackageManagerPicker
				compact
				manager={manager}
				setManager={setManager}
				settled={settled}
				fallback={fallback}
			/>
			{cycles ? (
				<code translate="no" title={command} className="min-w-0 truncate px-1">
					{settled
						? stemFor(manager)
						: PACKAGE_MANAGERS.map((item) => (
								<span
									key={item}
									{...PACKAGE_MANAGER_CHOICE.variant(item, fallback)}
								>
									{stemFor(item)}
								</span>
							))}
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
				<code
					translate="no"
					className="relative grid min-w-0 px-1 text-left leading-relaxed"
				>
					{settled ? (
						<SwapLine manager={manager} render={lineFor} />
					) : (
						PACKAGE_MANAGERS.map((item) => (
							<span
								key={item}
								{...PACKAGE_MANAGER_CHOICE.variant(item, fallback)}
								className="whitespace-pre-wrap [overflow-wrap:anywhere] [grid-area:1/1]"
							>
								{lineFor(item)}
							</span>
						))
					)}
				</code>
			)}
			<CopyButton
				key={command}
				size="sm"
				subject="command"
				value={command}
				aria-label={`${label}: ${command}`}
				title={command}
			/>
		</div>
	);
}
