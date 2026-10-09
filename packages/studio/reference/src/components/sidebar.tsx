import type { HttpMethods } from "fumadocs-openapi";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type {
	ReferenceOperation,
	ReferenceTagGroup,
} from "../lib/operations.ts";
import { routeHref } from "../lib/routing.ts";

// Groups operations by tag like Stripe's reference; the method is a badge so labels stay scannable.

// The status-code hues from styles.css: Fumadocs' own info/success/warning tones fall below 4.5:1 on the card.
const METHOD_TONE: Partial<Record<HttpMethods, string>> = {
	get: "text-(--senly-status-3xx)",
	post: "text-(--senly-status-2xx)",
	put: "text-(--senly-status-4xx)",
	patch: "text-(--senly-status-4xx)",
	delete: "text-(--senly-status-5xx)",
};

const PANEL_ID = "reference-endpoints";

const OperationLink = (props: {
	operation: ReferenceOperation;
	version: string | null;
	selected: boolean;
	onFollow: () => void;
}) => (
	<li>
		<a
			href={routeHref({
				operationId: props.operation.id,
				version: props.version,
			})}
			aria-current={props.selected ? "page" : undefined}
			onClick={props.onFollow}
			className={`flex items-baseline gap-2 rounded-md px-2 py-1 text-sm transition-colors pointer-coarse:py-3 ${
				props.selected
					? "bg-fd-primary/10 text-fd-primary"
					: "text-fd-muted-foreground hover:bg-fd-accent hover:text-fd-accent-foreground"
			}`}
		>
			<span
				className={`w-11 shrink-0 font-mono text-[10px] font-semibold uppercase ${
					METHOD_TONE[props.operation.method] ?? "text-fd-muted-foreground"
				}`}
			>
				{props.operation.method}
			</span>
			<span
				className={`min-w-0 truncate ${
					props.operation.deprecated ? "line-through" : ""
				}`}
			>
				{props.operation.title}
			</span>
		</a>
	</li>
);

/**
 * Below `md` the endpoint list folds behind a toggle and, while open, replaces the page (see `peer` in app.tsx).
 * `onChooseFromPanel` fires when an endpoint is picked from that open panel, whose link disappears with it.
 */
export const Sidebar = (props: {
	title: string;
	caption: string;
	controls: ReactNode;
	groups: readonly ReferenceTagGroup[];
	selectedOperationId: string | null;
	version: string | null;
	onChooseFromPanel: (operationId: string) => void;
}) => {
	const [open, setOpen] = useState(false);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	// A deep link selects an endpoint far down the list; bring it into view whenever the list shows.
	useEffect(() => {
		const list = listRef.current;
		const current = list?.querySelector('[aria-current="page"]');
		if (!list || !current) return;
		const listBox = list.getBoundingClientRect();
		const box = current.getBoundingClientRect();
		if (box.top < listBox.top || box.bottom > listBox.bottom) {
			current.scrollIntoView({ block: "center" });
		}
	}, [props.selectedOperationId, open]);

	return (
		<nav
			aria-label="API reference"
			data-open={open ? "" : undefined}
			className="peer flex shrink-0 flex-col border-b border-fd-border bg-fd-card max-md:data-open:min-h-0 max-md:data-open:flex-1 md:h-full md:w-80 md:border-e md:border-b-0"
			onKeyDown={(event) => {
				if (!open || event.key !== "Escape") return;
				setOpen(false);
				toggleRef.current?.focus();
			}}
		>
			<div className="flex items-center gap-3 px-4 py-3 md:px-5 md:pt-4">
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm font-semibold">{props.title}</p>
					<p className="text-xs text-fd-muted-foreground tabular-nums">
						{props.caption}
					</p>
				</div>
				<button
					ref={toggleRef}
					type="button"
					aria-expanded={open}
					aria-controls={PANEL_ID}
					className={`${buttonVariants({ size: "sm", variant: "outline" })} shrink-0 aria-expanded:bg-fd-accent pointer-coarse:min-h-11 md:hidden`}
					onClick={() => {
						setOpen((wasOpen) => !wasOpen);
					}}
				>
					Endpoints
				</button>
			</div>
			<div
				id={PANEL_ID}
				className={`${open ? "flex" : "hidden"} min-h-0 flex-1 flex-col md:flex`}
			>
				<div className="border-b border-fd-border px-4 pb-4 md:px-5">
					{props.controls}
				</div>
				<div
					ref={listRef}
					className="min-h-0 flex-1 overflow-y-auto p-2 md:p-3"
				>
					{props.groups.length === 0 ? (
						<p className="px-2 py-1 text-sm text-fd-muted-foreground">
							This document declares no operations.
						</p>
					) : (
						props.groups.map((group) => (
							<section key={group.name} className="mb-5">
								<h2 className="px-2 pb-1 text-xs font-semibold tracking-wide text-fd-foreground uppercase">
									{group.name}
								</h2>
								{group.description !== undefined && (
									<p className="px-2 pb-2 text-xs text-fd-muted-foreground">
										{group.description}
									</p>
								)}
								<ul className="space-y-px">
									{group.operations.map((operation) => (
										<OperationLink
											key={`${group.name}:${operation.id}`}
											operation={operation}
											version={props.version}
											selected={operation.id === props.selectedOperationId}
											onFollow={() => {
												if (open) props.onChooseFromPanel(operation.id);
												setOpen(false);
											}}
										/>
									))}
								</ul>
							</section>
						))
					)}
				</div>
			</div>
		</nav>
	);
};
