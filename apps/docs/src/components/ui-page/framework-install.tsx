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

	// `contents` makes each part a cell of the closing grid, so the code window can take the second column.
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
				className="mt-8 -ml-3 flex max-w-full items-stretch gap-1 lg:col-start-1 lg:row-start-3"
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
				className="mt-3 flex min-w-0 lg:col-start-1 lg:row-start-4"
			>
				<InstallTabsView commands={setup.commands} surface="band" />
			</div>
			<div className="mt-8 lg:col-start-1 lg:row-start-5">{action}</div>
			<CodeWindowView
				id={`${baseId}-code`}
				files={[setup.file]}
				contentKey={framework}
				label={`${FRAMEWORK_LABELS[framework]} checkout example`}
				className="mt-10 min-w-0 text-left lg:col-start-2 lg:row-[1/-1] lg:mt-0"
			/>
		</div>
	);
}

/** The install command and a checkout page for the visitor's framework, shared with the docs tabs. */
export function FrameworkInstall({
	setups,
	action,
}: {
	setups: Setups;
	action: ReactNode;
}) {
	const [framework, setFramework, settled] = useFramework();
	// Hydration renders every framework and the head styles show the stored one. Keeping that copy's
	// key once settled lets React reuse its DOM, so later switches update it instead of remounting.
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
