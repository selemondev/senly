import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/react/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	activityEmptyText,
	activityFilterOptions,
	ACTIVITY_KIND_LABELS,
	filterActivity,
	mergeActivity,
} from "../lib/detail-activity";
import type {
	ActivityEntry,
	ActivityFilter,
	ActivityRow,
} from "../lib/detail-activity";
import {
	DETAIL_LABELS,
	RELATED_ROWS,
	viewAllLabel,
} from "../lib/detail-vocabulary";
import { shortId } from "../lib/domain-format";
import { Field, FieldGrid } from "./detail-fields";
import type { FieldProps } from "./detail-fields";
import type { DomainColumn } from "./domain-columns";
import { JsonCard } from "./json-card";
import { OpenInDatabaseLink } from "./open-in-database";
import { RelatedCard, RelatedTable } from "./related-cards";
import type { RelatedCardProps } from "./related-cards";
import { StatusBadge } from "./status-badge";
import { StreamTimeCell } from "./time-cell";

import "./detail-layout.css";

export const AttentionBanner = ({
	tone = "destructive",
	title,
	children,
	action,
}: {
	tone?: "destructive" | "warning";
	title: string;
	children: ReactNode;
	action?: ReactNode;
}): ReactElement => (
	<Alert variant={tone} role="note" className="domain-attention">
		{tone === "warning" ? (
			<TriangleAlert aria-hidden="true" />
		) : (
			<CircleAlert aria-hidden="true" />
		)}
		<AlertTitle>{title}</AlertTitle>
		<AlertDescription>{children}</AlertDescription>
		{action === undefined || action === null ? null : (
			<div className="domain-attention__action">{action}</div>
		)}
	</Alert>
);

export type KeyFact = FieldProps & { key?: string };

export const KeyFacts = ({
	title = "Details",
	facts,
	children,
}: {
	title?: string;
	facts: ReadonlyArray<KeyFact>;
	children?: ReactNode;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">{title}</h2>
		<FieldGrid>
			{facts.map(({ key, ...fact }) => (
				<Field key={key ?? fact.label} {...fact} />
			))}
		</FieldGrid>
		{children}
	</Card>
);

export const RecordLink = ({
	link,
	id,
	label,
	prefix,
}: {
	link: LinkProps;
	id: string;
	label?: string | null | undefined;
	prefix?: string;
}): ReactElement => {
	const named = label !== null && label !== undefined && label !== "";
	return (
		<Tooltip>
			<TooltipTrigger
				render={<Link {...link} className="domain-field__link" />}
			>
				{prefix === undefined ? null : <>{prefix} </>}
				{named ? (
					label
				) : (
					<span className="domain-row-link__id" translate="no">
						{shortId(id)}
					</span>
				)}
			</TooltipTrigger>
			<TooltipContent>
				{named ? `${label} · ` : null}
				<span translate="no">{id}</span>
			</TooltipContent>
		</Tooltip>
	);
};

export const ViewAllLink = ({
	link,
	count,
	subject,
}: {
	link: LinkProps;
	count: number;
	subject: string;
}): ReactElement => (
	<Link
		{...link}
		className="domain-field__link domain-view-all"
		aria-label={`View all ${count} ${subject}`}
	>
		{viewAllLabel(count)}
	</Link>
);

export type RelatedRecordsProps<T extends { id: string }> = Omit<
	RelatedCardProps<T>,
	"viewAll" | "limit" | "total" | "actions"
> & {
	count?: number | null | undefined;
	limit?: number;
	viewAll?: { link: LinkProps; subject: string } | undefined;
	actions?: ReactNode;
};

export const RelatedRecords = <T extends { id: string }>({
	rows,
	count,
	limit = RELATED_ROWS,
	viewAll,
	actions,
	...card
}: RelatedRecordsProps<T>): ReactElement => {
	const total = count ?? rows.length;
	const shown = rows.slice(0, limit);
	const showViewAll = viewAll !== undefined && total > 0;
	return (
		<RelatedCard
			{...card}
			rows={shown}
			total={total}
			limit={limit}
			actions={
				<>
					{actions}
					{showViewAll ? (
						<ViewAllLink
							link={viewAll.link}
							count={total}
							subject={viewAll.subject}
						/>
					) : null}
				</>
			}
		/>
	);
};

export const MetadataCard = ({
	metadata,
	title = DETAIL_LABELS.metadata,
	empty = "No metadata.",
}: {
	metadata: unknown;
	title?: string;
	empty?: string;
}): ReactElement => {
	const entries =
		typeof metadata === "object" &&
		metadata !== null &&
		!Array.isArray(metadata)
			? Object.entries(metadata)
			: [];
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">
				{title}
				<Badge variant="secondary">{entries.length}</Badge>
			</h2>
			{entries.length === 0 ? (
				<p className="domain-related__empty">{empty}</p>
			) : (
				<FieldGrid>
					{entries.map(([key, value]) => (
						<Field
							key={key}
							label={key}
							mono
							value={typeof value === "string" ? value : JSON.stringify(value)}
						/>
					))}
				</FieldGrid>
			)}
		</Card>
	);
};

export const RawDataCard = ({
	record,
	table,
	id,
	column,
	title = DETAIL_LABELS.rawData,
}: {
	record: unknown;
	table?: string;
	id: string;
	column?: string;
	title?: string;
}): ReactElement | null => (
	<JsonCard
		title={title}
		sections={[{ label: title, value: record }]}
		actions={
			table === undefined ? null : (
				<OpenInDatabaseLink table={table} id={id} column={column} />
			)
		}
	/>
);

const ACTIVITY_COLUMNS: ReadonlyArray<DomainColumn<ActivityEntry>> = [
	{
		id: "at",
		header: "Time",
		kind: "datetime",
		priority: 1,
		cell: (entry) => (
			<StreamTimeCell iso={entry.at} testClock={entry.testClock} />
		),
	},
	{
		id: "kind",
		header: "Type",
		kind: "text",
		priority: 2,
		cell: (entry) => ACTIVITY_KIND_LABELS[entry.kind],
	},
	{
		id: "title",
		header: "Activity",
		kind: "text",
		priority: 1,
		cell: (entry) => {
			const label = (
				<span className="domain-cell__clip" translate="no">
					{entry.title}
				</span>
			);
			return (
				<span className="domain-activity__summary">
					{entry.link === null || entry.link === undefined ? (
						label
					) : (
						<Link {...entry.link} className="domain-row-link">
							{label}
						</Link>
					)}
					{entry.detail === null ||
					entry.detail === undefined ||
					entry.detail === "" ? null : (
						<span className="domain-note">{entry.detail}</span>
					)}
				</span>
			);
		},
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 2,
		cell: (entry) =>
			entry.status === null || entry.status === undefined ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<StatusBadge tone={entry.status.tone} title={entry.status.title}>
					{entry.status.label}
				</StatusBadge>
			),
	},
];

export const ActivityCard = ({
	rows,
	record,
	limit = 10,
	viewAll,
}: {
	rows: ReadonlyArray<ActivityRow>;
	record: string;
	limit?: number;
	viewAll?: { link: LinkProps; subject: string; count?: number } | undefined;
}): ReactElement => {
	const [filter, setFilter] = useState<ActivityFilter>("all");
	const [expanded, setExpanded] = useState(false);
	const entries = mergeActivity(rows);
	const options = activityFilterOptions(entries);
	const active = options.some((option) => option.value === filter)
		? filter
		: "all";
	const visible = filterActivity(entries, active);
	const shown = expanded ? visible : visible.slice(0, limit);
	const hidden = visible.length - shown.length;
	return (
		<Card className="domain-card domain-activity">
			<div className="domain-related__head">
				<h2 className="domain-card__title">
					{DETAIL_LABELS.activity}
					<Badge variant="secondary">{entries.length}</Badge>
				</h2>
				{viewAll === undefined ? null : (
					<div className="domain-related__actions">
						<ViewAllLink
							link={viewAll.link}
							count={viewAll.count ?? entries.length}
							subject={viewAll.subject}
						/>
					</div>
				)}
			</div>
			{options.length === 0 ? null : (
				<ToggleGroup
					className="domain-activity__filters"
					aria-label="Filter activity"
					value={[active]}
					onValueChange={(next: unknown[]) => {
						const value = options.find((option) => option.value === next[0]);
						if (value !== undefined) {
							setFilter(value.value);
							setExpanded(false);
						}
					}}
				>
					{options.map((option) => (
						<ToggleGroupItem key={option.value} value={option.value}>
							{option.label}
							<span className="domain-activity__count">{option.count}</span>
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			)}
			{shown.length === 0 ? (
				<p className="domain-related__empty">
					{activityEmptyText(record, active)}
				</p>
			) : (
				<RelatedTable
					label={DETAIL_LABELS.activity}
					columns={ACTIVITY_COLUMNS}
					rows={shown.map((entry) => ({ ...entry, id: entry.key }))}
				/>
			)}
			{hidden > 0 ? (
				<Button
					variant="ghost"
					size="xs"
					className="domain-card__toggle"
					onClick={() => setExpanded(true)}
				>
					Show {hidden} more
				</Button>
			) : null}
		</Card>
	);
};
