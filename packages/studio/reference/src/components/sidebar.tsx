import type { HttpMethods } from "fumadocs-openapi";
import type { ReactNode } from "react";

import type {
	ReferenceOperation,
	ReferenceTagGroup,
} from "../lib/operations.ts";
import { routeHref } from "../lib/routing.ts";

/**
 * Stripe's reference navigates by resource, not by URL: the document's `tags[]`
 * are the resources, and each tag's operations are listed by their summary. The
 * method is a badge rather than part of the label so the labels stay scannable.
 */

const METHOD_TONE: Partial<Record<HttpMethods, string>> = {
	get: "text-fd-info",
	post: "text-fd-success",
	put: "text-fd-warning",
	patch: "text-fd-warning",
	delete: "text-fd-error",
};

const OperationLink = (props: {
	operation: ReferenceOperation;
	version: string | null;
	selected: boolean;
}) => (
	<li>
		<a
			href={routeHref({
				operationId: props.operation.id,
				version: props.version,
			})}
			aria-current={props.selected ? "page" : undefined}
			className={`flex items-baseline gap-2 rounded-md px-2 py-1 text-sm transition-colors ${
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

export const Sidebar = (props: {
	groups: readonly ReferenceTagGroup[];
	selectedOperationId: string | null;
	version: string | null;
	header: ReactNode;
}) => (
	<nav
		aria-label="API reference"
		className="flex h-full w-80 shrink-0 flex-col border-r border-fd-border bg-fd-card"
	>
		<div className="border-b border-fd-border p-4">{props.header}</div>
		<div className="min-h-0 flex-1 overflow-y-auto p-3">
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
								/>
							))}
						</ul>
					</section>
				))
			)}
		</div>
	</nav>
);
