"use client";

import {
	useId,
	useRef,
	useState,
	type KeyboardEvent,
	type ReactNode,
} from "react";

import {
	InstallTabsView,
	type InstallCommand,
} from "../landing/install-tabs-view";
import { cn } from "../landing/kit/cn";
import {
	CodeWindowView,
	type HighlightedFile,
} from "../landing/kit/code-window-view";
import {
	DEFAULT_FRAMEWORK,
	FRAMEWORK_CHOICE,
	FRAMEWORK_LABELS,
	FRAMEWORKS,
	type Framework,
} from "../landing/kit/framework";
import { FrameworkLogo } from "../landing/kit/framework-logo";
import type { PackageManager } from "../landing/kit/install-command";
import { nextTabIndex } from "../landing/kit/tabs";
import { useFramework } from "../landing/kit/use-framework";

export interface FrameworkSetup {
	commands: Record<PackageManager, InstallCommand>;
	file: HighlightedFile;
}

type Setups = Record<Framework, FrameworkSetup>;

function Setup({
	framework,
	setups,
	action,
	onSelect,
	variant,
}: {
	framework: Framework;
	setups: Setups;
	action: ReactNode;
	onSelect: (framework: Framework) => void;
	variant?: Framework;
}) {
	const [expanded, setExpanded] = useState(false);
	const baseId = useId();
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const current = FRAMEWORKS.indexOf(framework);
	const setup = setups[framework];

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const next = nextTabIndex(event.key, current, FRAMEWORKS.length);
		const item = next === null ? undefined : FRAMEWORKS[next];
		if (next === null || item === undefined) return;
		event.preventDefault();
		onSelect(item);
		tabRefs.current[next]?.focus();
	}

	return (
		<div
			{...(variant === undefined
				? {}
				: FRAMEWORK_CHOICE.variant(variant, DEFAULT_FRAMEWORK))}
			className="contents"
		>
			<div
				role="tablist"
				aria-label="Framework"
				onKeyDown={onKeyDown}
				className="mt-8 flex max-w-full items-stretch justify-center gap-1"
			>
				{FRAMEWORKS.map((item, index) => {
					const selected = index === current;
					return (
						<button
							key={item}
							ref={(node) => {
								tabRefs.current[index] = node;
							}}
							id={`${baseId}-tab-${item}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel ${baseId}-code`}
							tabIndex={selected ? 0 : -1}
							onClick={() => onSelect(item)}
							className={cn(
								"relative inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand",
								selected
									? "text-fd-foreground"
									: "text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							<FrameworkLogo framework={item} className="size-4" />
							{FRAMEWORK_LABELS[item]}
							{/* Rendered per tab, not measured, so the server HTML already marks the stored framework. */}
							{selected ? (
								<span
									aria-hidden="true"
									className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-brand"
								/>
							) : null}
						</button>
					);
				})}
			</div>
			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${framework}`}
				className="mt-3 flex min-w-0 justify-center"
			>
				<InstallTabsView commands={setup.commands} surface="band" />
			</div>
			<div className="mt-8 flex justify-center">{action}</div>
			<div className="relative mt-12 w-full min-w-0">
				<div className={cn("overflow-hidden", !expanded && "max-h-[26rem]")}>
					<CodeWindowView
						id={`${baseId}-code`}
						files={[setup.file]}
						contentKey={framework}
						label={`${FRAMEWORK_LABELS[framework]} checkout example`}
						className="w-full min-w-0 text-left"
					/>
				</div>
				{expanded ? null : (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-fd-background to-transparent"
					/>
				)}
				<div
					className={cn(
						"flex justify-center",
						expanded ? "mt-4" : "absolute inset-x-0 bottom-4",
					)}
				>
					<button
						type="button"
						aria-expanded={expanded}
						aria-controls={`${baseId}-code`}
						onClick={() => setExpanded((value) => !value)}
						className="inline-flex h-11 items-center rounded-full border border-fd-border bg-fd-card px-5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						{expanded ? "Collapse" : "Expand"}
					</button>
				</div>
			</div>
		</div>
	);
}

export function FrameworkInstall({
	setups,
	action,
}: {
	setups: Setups;
	action: ReactNode;
}) {
	const [framework, setFramework, settled] = useFramework();
	const [settledKey, setSettledKey] = useState<Framework | null>(null);
	if (settled && settledKey === null) setSettledKey(framework);

	if (!settled) {
		return FRAMEWORKS.map((item) => (
			<Setup
				key={item}
				framework={item}
				setups={setups}
				action={action}
				onSelect={setFramework}
				variant={item}
			/>
		));
	}
	return (
		<Setup
			key={settledKey ?? framework}
			framework={framework}
			setups={setups}
			action={action}
			onSelect={setFramework}
		/>
	);
}
