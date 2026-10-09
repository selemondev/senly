import type { ReactNode } from "react";

import { SAVED_QUERIES } from "@/components/studio/fixture";
import type { SavedQuery } from "@/components/studio/types";

import { cn } from "./kit/cn";

const ICONS = {
	menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
	search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM10.6 10.6 14 14",
	play: "M5 3.5v9l7-4.5z",
	pause: "M5.5 3.5v9M10.5 3.5v9",
	chevron: "M4.5 6.5 8 10l3.5-3.5",
	plus: "M8 3.5v9M3.5 8h9",
	prev: "M9.5 4.5 6 8l3.5 3.5",
	next: "M6.5 4.5 10 8l-3.5 3.5",
	download: "M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13.5h10",
} as const;

function Icon({
	name,
	className,
}: {
	name: keyof typeof ICONS;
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

export function StudioWindow({ children }: { children: ReactNode }) {
	return (
		<div className="@container flex size-full flex-col overflow-hidden rounded-xl border border-fd-border bg-fd-card text-fd-foreground">
			<div className="flex h-8 shrink-0 items-center gap-3 border-b border-fd-border bg-fd-muted px-3">
				<span className="flex w-10 shrink-0 gap-1.5">
					<span className="size-2 rounded-full bg-fd-foreground/15" />
					<span className="size-2 rounded-full bg-fd-foreground/15" />
					<span className="size-2 rounded-full bg-fd-foreground/15" />
				</span>
				<span className="mx-auto flex h-5 min-w-0 items-center gap-1.5 rounded-md border border-fd-border bg-fd-card px-2.5 font-mono text-[10.5px] text-fd-muted-foreground @min-[26rem]:w-48 @min-[26rem]:justify-center">
					<span className="size-1.5 shrink-0 rounded-full bg-[var(--senly-color-success)]" />
					<span className="truncate">127.0.0.1:4983</span>
				</span>
				<span className="w-10 shrink-0" />
			</div>
			<div className="flex h-9 shrink-0 items-center gap-2 border-b border-fd-border px-3">
				<span className="grid size-6 place-items-center rounded-md border border-fd-border text-fd-muted-foreground">
					<Icon name="menu" />
				</span>
				<span className="flex h-6 items-center gap-1.5 rounded-md border border-fd-border px-2 text-[11px] text-fd-muted-foreground">
					<Icon name="search" />
					Search actions
					<kbd className="ml-1.5 rounded bg-fd-muted px-1 font-mono text-[9.5px]">
						Ctrl+K
					</kbd>
				</span>
			</div>
			<div className="relative min-h-0 flex-1 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-t after:from-fd-card">
				{children}
			</div>
		</div>
	);
}

function PageHeader({
	title,
	tabs,
	activeTab = 0,
	children,
}: {
	title: string;
	tabs?: readonly string[];
	activeTab?: number;
	children: ReactNode;
}) {
	return (
		<div className="flex h-11 items-center gap-2 px-3">
			<span className="text-[13px] font-semibold">{title}</span>
			{tabs ? (
				<span className="hidden gap-0.5 rounded-md bg-fd-muted p-0.5 text-[10.5px] @min-[22rem]:flex">
					{tabs.map((tab, index) => (
						<span
							key={tab}
							className={cn(
								"rounded border px-1.5 py-px",
								index === activeTab
									? "border-fd-border bg-fd-card"
									: "border-transparent text-fd-muted-foreground",
							)}
						>
							{tab}
						</span>
					))}
				</span>
			) : null}
			<span className="ml-auto flex items-center gap-1.5">{children}</span>
		</div>
	);
}

function Control({
	children,
	show = "inline-flex",
	primary = false,
	square = false,
	className,
}: {
	children: ReactNode;
	show?: string;
	primary?: boolean;
	square?: boolean;
	className?: string;
}) {
	return (
		<span
			data-brand={primary ? "fill" : undefined}
			className={cn(
				show,
				"h-6 items-center gap-1 rounded-md border text-[10.5px] whitespace-nowrap",
				square ? "px-1" : "px-2",
				primary
					? "border-transparent bg-[var(--senly-color-primary)] text-[var(--senly-color-primary-foreground)]"
					: "border-fd-border bg-fd-card",
				className,
			)}
		>
			{children}
		</span>
	);
}

function Select({ label, show }: { label: string; show?: string }) {
	return (
		<Control show={show}>
			{label}
			<Icon name="chevron" className="ml-2 text-fd-muted-foreground" />
		</Control>
	);
}

type Column = { label: string; className: string; mono?: boolean };

function Table({
	columns,
	rows,
}: {
	columns: readonly Column[];
	rows: readonly (readonly ReactNode[])[];
}) {
	return (
		<div className="mx-3 overflow-hidden rounded-lg border border-fd-border">
			<div className="flex h-7 items-center gap-3 bg-fd-muted/50 px-2.5 text-[10px] text-fd-muted-foreground">
				{columns.map((column) => (
					<span
						key={column.label}
						className={cn("min-w-0 truncate", column.className)}
					>
						{column.label}
					</span>
				))}
			</div>
			{rows.map((row, rowIndex) => (
				<div
					key={rowIndex}
					className="flex h-7 items-center gap-3 border-t border-fd-border px-2.5 text-[10.5px]"
				>
					{row.map((cell, cellIndex) => (
						<span
							key={cellIndex}
							className={cn(
								"min-w-0 truncate",
								columns[cellIndex]?.className,
								columns[cellIndex]?.mono && "font-mono",
							)}
						>
							{cell}
						</span>
					))}
				</div>
			))}
		</div>
	);
}

type Tone = "success" | "warning" | "danger" | "neutral";

const TONES: Record<Tone, string> = {
	success:
		"bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]",
	warning:
		"bg-[var(--senly-color-warning-subtle)] text-[var(--senly-color-warning-subtle-foreground)]",
	danger:
		"bg-[var(--senly-color-destructive-subtle)] text-[var(--senly-color-destructive-subtle-foreground)]",
	neutral: "bg-fd-muted text-fd-muted-foreground",
};

function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
	return (
		<span
			className={cn(
				"inline-flex h-[18px] items-center rounded px-1.5 text-[10px] font-medium",
				TONES[tone],
			)}
		>
			{children}
		</span>
	);
}

function Muted({ children }: { children: ReactNode }) {
	return <span className="text-fd-muted-foreground">{children}</span>;
}

const EVENT_COLUMNS = [
	{ label: "Event type", className: "flex-[1.4]", mono: true },
	{
		label: "Object",
		className: "hidden flex-1 @min-[22rem]:block",
		mono: true,
	},
	{ label: "ID", className: "hidden flex-1 @min-[26rem]:block", mono: true },
	{ label: "Created", className: "w-24 shrink-0 text-right" },
] as const;

const EVENTS = [
	["customer.deleted", "cus_01a0…35d9", "evt_01a0…b182", "Oct 1, 9:37 PM"],
	["customer.created", "cus_01a0…35d9", "evt_01a0…d90c", "Oct 1, 9:26 PM"],
	["invoice.paid", "in_4005…4b47", "evt_4008…1243", "Oct 1, 8:00 PM"],
	[
		"payment_intent.succeeded",
		"pi_4005…4b52",
		"evt_4008…124e",
		"Oct 1, 2:00 PM",
	],
	["payment_intent.failed", "pi_4005…4b53", "evt_4008…124f", "Oct 1, 1:12 PM"],
	["subscription.updated", "sub_4005…4b4a", "evt_4008…1246", "Sep 30, 8:00 PM"],
	[
		"transaction.completed",
		"txn_4005…4b4b",
		"evt_4008…1247",
		"Sep 30, 2:00 PM",
	],
	["discount.created", "di_400f…e1c5", "evt_4008…124d", "Sep 30, 8:00 AM"],
	["price.created", "price_4003…c6c4", "evt_4008…124c", "Sep 29, 2:00 AM"],
	["product.updated", "prod_4002…8480", "evt_4008…124a", "Sep 28, 2:00 PM"],
	[
		"webhook_endpoint.updated",
		"we_4005…4b4c",
		"evt_4008…1248",
		"Sep 28, 8:00 AM",
	],
	["invoice.created", "in_4005…4b48", "evt_4008…1244", "Sep 27, 2:00 AM"],
] as const;

export function EventsScreen() {
	return (
		<StudioWindow>
			<PageHeader title="Events">
				<Control
					show="hidden @min-[26rem]:inline-flex"
					className="w-36 text-fd-muted-foreground"
				>
					<Icon name="search" />
					Filter by event type
				</Control>
				<Control>
					<Icon name="play" />
					Watch live events
				</Control>
				<span className="hidden items-center gap-1 text-[10px] text-fd-muted-foreground @min-[22rem]:flex">
					<span className="size-1.5 rounded-full bg-fd-muted-foreground/60" />
					Paused
				</span>
			</PageHeader>
			<Table
				columns={EVENT_COLUMNS}
				rows={EVENTS.map(([type, object, id, created]) => [
					type,
					<Muted key="object">{object}</Muted>,
					<Muted key="id">{id}</Muted>,
					<Muted key="created">{created}</Muted>,
				])}
			/>
		</StudioWindow>
	);
}

const DELIVERY_COLUMNS = [
	{ label: "Event", className: "flex-[1.2]", mono: true },
	{ label: "Endpoint", className: "hidden flex-[1.4] @min-[26rem]:block" },
	{ label: "Status", className: "w-[4.5rem] shrink-0" },
	{ label: "Code", className: "hidden w-9 shrink-0 @min-[22rem]:block" },
	{ label: "Attempts", className: "w-12 shrink-0 text-right" },
] as const;

type Delivery = readonly [
	event: string,
	endpoint: string,
	status: string,
	tone: Tone,
	code: string,
	attempts: number,
];

const DELIVERIES: readonly Delivery[] = [
	["price.created", "analytics", "Succeeded", "success", "200", 1],
	["product.updated", "primary", "Succeeded", "success", "200", 1],
	["webhook_endpoint.updated", "ops-alerts", "Retrying", "warning", "", 3],
	["subscription.updated", "primary", "Failed", "danger", "502", 5],
	["transaction.completed", "analytics", "Pending", "neutral", "", 0],
	["customer.created", "legacy-crm", "Succeeded", "success", "200", 1],
	["invoice.created", "ops-alerts", "Succeeded", "success", "200", 1],
	["invoice.paid", "analytics", "Sending", "neutral", "", 0],
	["payment_intent.failed", "primary", "Retrying", "warning", "", 3],
	["payment_intent.succeeded", "legacy-crm", "Pending", "neutral", "", 0],
	["discount.created", "ops-alerts", "Failed", "danger", "502", 5],
	["price.created", "primary", "Succeeded", "success", "200", 1],
];

export function WebhooksScreen() {
	return (
		<StudioWindow>
			<PageHeader
				title="Webhooks"
				tabs={["Endpoints", "Deliveries"]}
				activeTab={1}
			>
				<Select label="All statuses" show="hidden @min-[26rem]:inline-flex" />
				<Control>
					<Icon name="pause" />
					Pause live deliveries
				</Control>
				<span className="hidden items-center gap-1 text-[10px] text-fd-muted-foreground @min-[30rem]:flex">
					<span className="size-1.5 rounded-full bg-[var(--senly-color-success)]" />
					Live
				</span>
			</PageHeader>
			<Table
				columns={DELIVERY_COLUMNS}
				rows={DELIVERIES.map(
					([event, endpoint, status, tone, code, attempts]) => [
						event,
						<Muted key="endpoint">hooks.acme.test/senly/{endpoint}</Muted>,
						<Badge key="status" tone={tone}>
							{status}
						</Badge>,
						code ? (
							<Badge key="code" tone={tone}>
								{code}
							</Badge>
						) : (
							<Muted key="code">–</Muted>
						),
						attempts,
					],
				)}
			/>
		</StudioWindow>
	);
}

const METER_COLUMNS = [
	{ label: "Name", className: "flex-1" },
	{
		label: "Event name",
		className: "hidden flex-1 @min-[22rem]:block",
		mono: true,
	},
	{ label: "Aggregation", className: "flex-[1.2]" },
	{ label: "Status", className: "w-14 shrink-0" },
	{ label: "Created", className: "hidden w-20 shrink-0 @min-[26rem]:block" },
] as const;

type Meter = readonly [
	name: string,
	event: string,
	aggregation: string,
	property: string,
	active: boolean,
	created: string,
];

const METERS: readonly Meter[] = [
	["API calls", "api.call", "Sum of", "quantity", true, "Mar 21, 2025"],
	["SMS sent", "sms.sent", "Count", "", false, "Jun 19, 2025"],
	["Active seats", "seat.changed", "Max of", "seats", true, "Jul 2, 2025"],
	["Emails sent", "email.sent", "Count", "", true, "Aug 8, 2025"],
	["Build minutes", "build.finished", "Sum of", "minutes", true, "Sep 3, 2025"],
	["Exports", "report.exported", "Count", "", false, "Sep 21, 2025"],
];

export function UsageScreen() {
	return (
		<StudioWindow>
			<PageHeader title="Usage" tabs={["Meters", "Events"]}>
				<Select label="All statuses" show="hidden @min-[30rem]:inline-flex" />
				<Control primary>
					<Icon name="plus" />
					Create meter
				</Control>
			</PageHeader>
			<Table
				columns={METER_COLUMNS}
				rows={METERS.map(
					([name, event, aggregation, property, active, created]) => [
						name,
						<Muted key="event">{event}</Muted>,
						<span key="aggregation">
							{aggregation}
							{property ? (
								<span className="font-mono text-fd-muted-foreground">
									{" "}
									{property}
								</span>
							) : null}
						</span>,
						<Badge key="status" tone={active ? "success" : "neutral"}>
							{active ? "Active" : "Inactive"}
						</Badge>,
						<Muted key="created">{created}</Muted>,
					],
				)}
			/>
			<div className="flex items-center justify-between px-3 py-2.5 text-[10.5px] text-fd-muted-foreground">
				Showing 1–6
				<span className="flex items-center gap-1">
					<Select label="50 per page" />
					<Control square>
						<Icon name="prev" />
					</Control>
					<Control square>
						<Icon name="next" />
					</Control>
				</span>
			</div>
		</StudioWindow>
	);
}

const SQL_KEYWORDS = {
	select: true,
	as: true,
	count: true,
	sum: true,
	from: true,
	join: true,
	on: true,
	where: true,
	group: true,
	order: true,
	by: true,
	desc: true,
} as const satisfies Record<string, true>;

function savedQuery(id: string): SavedQuery {
	const query = SAVED_QUERIES.find((candidate) => candidate.id === id);
	if (!query) throw new Error(`Unknown saved query: ${id}`);
	return query;
}

const QUERY = savedQuery("open-invoices-by-customer");
const SQL_LINES = QUERY.sql.split("\n");

function SqlLine({ line }: { line: string }) {
	return line.split(/('[^']*'|\w+)/).map((part, index) => {
		if (Object.hasOwn(SQL_KEYWORDS, part)) {
			return (
				<span key={index} className="font-medium text-fd-foreground">
					{part}
				</span>
			);
		}
		if (part.startsWith("'")) {
			return (
				<span
					key={index}
					className="text-[var(--senly-color-success-subtle-foreground)]"
				>
					{part}
				</span>
			);
		}
		return /\w/.test(part) ? (
			<span key={index} className="text-fd-foreground/75">
				{part}
			</span>
		) : (
			<span key={index} className="text-fd-muted-foreground">
				{part}
			</span>
		);
	});
}

const RESULT_COLUMNS = QUERY.columns.map((column, index) =>
	index === 0
		? { label: column.name, className: "flex-[1.4]" }
		: { label: column.name, className: "flex-1 text-right", mono: true },
);

export function SqlScreen() {
	return (
		<StudioWindow>
			<PageHeader title="SQL console">
				<Control show="hidden @min-[26rem]:inline-flex">History</Control>
				<Control>Saved</Control>
				<Control primary>
					<Icon name="play" />
					Run
				</Control>
			</PageHeader>
			<div className="flex items-center gap-2 px-3 pb-2 text-[10.5px]">
				<Muted>Saved query</Muted>
				<Select label={QUERY.label} />
			</div>
			<div className="mx-3 flex rounded-lg border border-fd-border bg-fd-muted/40 py-2 font-mono text-[10.5px] leading-4">
				<span
					aria-hidden="true"
					className="w-7 shrink-0 pr-2 text-right text-fd-muted-foreground/60 select-none"
				>
					{SQL_LINES.map((_, index) => (
						<span key={index} className="block">
							{index + 1}
						</span>
					))}
				</span>
				<code className="min-w-0 overflow-hidden whitespace-pre">
					{SQL_LINES.map((line) => (
						<span key={line} className="block truncate">
							<SqlLine line={line} />
						</span>
					))}
				</code>
			</div>
			<div className="flex h-10 items-center gap-2 px-3 text-[10.5px]">
				<Muted>{QUERY.rows.length} rows</Muted>
				<span className="ml-auto flex items-center gap-1.5">
					<Control>
						<Icon name="download" />
						Export
					</Control>
					<span className="hidden font-mono text-[10px] text-fd-muted-foreground @min-[22rem]:inline">
						{QUERY.durationMs}ms
					</span>
				</span>
			</div>
			<Table columns={RESULT_COLUMNS} rows={QUERY.rows} />
		</StudioWindow>
	);
}

const SHORTCUTS = [
	["Customers", "C"],
	["Products", "P"],
	["Prices", "R"],
	["Discounts", "D"],
	["Payment intents", "A"],
	["Transactions", "T"],
] as const;

function Key({ children }: { children: string }) {
	return (
		<kbd className="grid h-4 min-w-4 place-items-center rounded bg-fd-muted px-1 font-mono text-[9.5px] text-fd-muted-foreground">
			{children}
		</kbd>
	);
}

export function PaletteScreen() {
	return (
		<div className="@container relative size-full">
			<UsageScreen />
			<div className="absolute inset-x-px top-8 bottom-px rounded-b-xl bg-fd-background/70">
				<div className="mx-auto mt-8 flex w-[min(20rem,88%)] flex-col gap-1.5 rounded-xl border border-fd-border bg-fd-popover p-2 text-fd-popover-foreground shadow-[0_16px_40px_-16px_rgb(0_0_0/0.25)]">
					<span
						data-brand="line"
						className="flex h-8 items-center rounded-md border border-[var(--senly-color-ring)] px-2.5 text-[11.5px]"
					>
						go to
						<span className="ml-px h-3.5 w-px bg-fd-foreground" />
					</span>
					<span className="px-2.5 pt-1 text-[9.5px] tracking-wider text-fd-muted-foreground uppercase">
						Navigation
					</span>
					<span className="flex flex-col">
						{SHORTCUTS.map(([page, key], index) => (
							<span
								key={page}
								className={cn(
									"h-[26px] items-center justify-between rounded-md px-2.5 text-[11px]",
									index === 0 && "bg-fd-accent text-fd-accent-foreground",
									index === SHORTCUTS.length - 1
										? "hidden @min-[22rem]:flex"
										: "flex",
								)}
							>
								Go to {page}
								<span className="flex items-center gap-1 text-[10px] text-fd-muted-foreground">
									<Key>G</Key>
									then
									<Key>{key}</Key>
								</span>
							</span>
						))}
					</span>
				</div>
			</div>
		</div>
	);
}
