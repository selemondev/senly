"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { DELIVERIES, EVENTS } from "../fixture";
import type {
	Delivery,
	DeliveryStatus,
	RouteId,
	StudioEvent,
	Tone,
	ViewProps,
} from "../types";
import {
	Badge,
	Button,
	DataTable,
	formatTime,
	Icon,
	JsonBlock,
	Mono,
	Muted,
	shortId,
	ViewHeader,
} from "../ui";
import type { TableColumn } from "../ui";

const DELIVERY_STATUSES: Record<DeliveryStatus, { label: string; tone: Tone }> =
	{
		PENDING: { label: "Pending", tone: "neutral" },
		PROCESSING: { label: "Sending", tone: "neutral" },
		SUCCEEDED: { label: "Succeeded", tone: "success" },
		FAILED: { label: "Failed", tone: "danger" },
		RETRYING: { label: "Retrying", tone: "warning" },
	};

/** The id prefixes real Studio links to a page, with the object type it names. */
const OBJECT_ROUTES = {
	cus: { type: "customer", route: "customers" },
	sub: { type: "subscription", route: "subscriptions" },
	in: { type: "invoice", route: "invoices" },
	mtr: { type: "meter", route: "usage" },
	we: { type: "webhook_endpoint", route: "webhooks" },
	pi: { type: "payment_intent", route: null },
	txn: { type: "transaction", route: null },
	prod: { type: "product", route: null },
	price: { type: "price", route: null },
	di: { type: "discount", route: null },
	cs: { type: "checkout_session", route: null },
} as const satisfies Record<string, { type: string; route: RouteId | null }>;

const LINK =
	"inline-flex min-h-6 items-center rounded-sm text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const LIST_COLUMNS: readonly TableColumn[] = [
	{ label: "Event type", mono: true },
	{ label: "Object", className: "hidden @min-[34rem]:table-cell", mono: true },
	{ label: "Delivery" },
	{ label: "Failed attempts", className: "hidden @min-[44rem]:table-cell" },
	{ label: "ID", className: "hidden @min-[52rem]:table-cell", mono: true },
	{ label: "Created", className: "hidden @min-[26rem]:table-cell" },
];

const DELIVERY_COLUMNS: readonly TableColumn[] = [
	{ label: "Endpoint" },
	{ label: "Status" },
	{ label: "Code", className: "hidden @min-[24rem]:table-cell" },
	{ label: "Attempts", className: "hidden @min-[32rem]:table-cell" },
	{ label: "Duration", className: "hidden @min-[40rem]:table-cell" },
	{ label: "Created", className: "hidden @min-[46rem]:table-cell" },
];

const objectOf = (id: string) => {
	const prefix = id.slice(0, id.indexOf("_"));
	return Object.entries(OBJECT_ROUTES).find(([key]) => key === prefix)?.[1];
};

const deliveriesOf = (event: StudioEvent): Delivery[] =>
	DELIVERIES.filter((delivery) => delivery.eventId === event.id).sort((a, b) =>
		b.createdAt.localeCompare(a.createdAt),
	);

/** Every attempt fails except a delivery's final successful one, whatever its status. */
const failedAttempts = (deliveries: readonly Delivery[]): number =>
	deliveries.reduce(
		(sum, delivery) =>
			sum + delivery.attempts - (delivery.status === "SUCCEEDED" ? 1 : 0),
		0,
	);

const hostOf = (url: string): string => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

function StatusBadge({ status }: { status: DeliveryStatus }) {
	const { label, tone } = DELIVERY_STATUSES[status];
	return <Badge tone={tone}>{label}</Badge>;
}

function CrossLink({
	to,
	navigate,
	title,
	children,
}: {
	to: RouteId | null | undefined;
	navigate: ViewProps["navigate"];
	title?: string;
	children: ReactNode;
}) {
	if (navigate === undefined || to === undefined || to === null)
		return <span title={title}>{children}</span>;
	return (
		<button
			type="button"
			title={title}
			onClick={() => navigate(to)}
			className={LINK}
		>
			{children}
		</button>
	);
}

function CopyId({ id, label }: { id: string; label: string }) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);

	return (
		<span className="flex min-w-0 items-center gap-1">
			<Mono className="min-w-0 truncate text-[10.5px] text-fd-muted-foreground">
				{id}
			</Mono>
			<Button
				variant="ghost"
				size="icon"
				label={label}
				onClick={() => {
					void navigator.clipboard?.writeText(id).then(
						() => setCopied(true),
						() => setCopied(false),
					);
				}}
			>
				<Icon name={copied ? "check" : "copy"} />
			</Button>
			<span role="status" className="sr-only">
				{copied ? "Copied" : ""}
			</span>
		</span>
	);
}

function Card({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h4 className="text-[11.5px] font-semibold">{title}</h4>
			{children}
		</section>
	);
}

function EventDetail({
	event,
	onBack,
	navigate,
}: {
	event: StudioEvent;
	onBack: () => void;
	navigate: ViewProps["navigate"];
}) {
	const heading = useRef<HTMLHeadingElement>(null);
	const deliveries = deliveriesOf(event);
	const last = deliveries[0];
	const object = objectOf(event.objectId);

	useEffect(() => {
		heading.current?.focus();
	}, []);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-3 pt-2 pb-4">
			<div className="flex flex-col gap-1.5">
				<Button
					variant="ghost"
					size="sm"
					onClick={onBack}
					className="self-start"
				>
					<Icon name="chevron" className="rotate-90" />
					Events
				</Button>
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<h3
						ref={heading}
						tabIndex={-1}
						className="min-w-0 truncate font-mono text-[14px] font-semibold outline-none"
						translate="no"
					>
						{event.type}
					</h3>
					{last === undefined ? null : <StatusBadge status={last.status} />}
				</div>
				<span className="text-[10.5px]">
					<Muted>Created {formatTime(event.createdAt)}</Muted>
				</span>
				<CopyId id={event.id} label="Copy event id" />
			</div>

			<Card title="Details">
				<dl className="rounded-lg border border-fd-border px-3 py-2.5 text-[11px]">
					<div className="flex min-w-0 flex-col gap-0.5">
						<dt className="text-[10px] text-fd-muted-foreground">Object</dt>
						<dd className="flex min-w-0 flex-wrap items-center gap-1">
							{object === undefined ? null : <span>{object.type}</span>}
							<span className="min-w-0 truncate font-mono" translate="no">
								<CrossLink to={object?.route} navigate={navigate}>
									{event.objectId}
								</CrossLink>
							</span>
						</dd>
					</div>
				</dl>
			</Card>

			<Card title="Deliveries">
				{deliveries.length === 0 ? (
					<p className="rounded-lg border border-fd-border px-3 py-3 text-[11px] text-fd-muted-foreground">
						No deliveries for this event yet.
					</p>
				) : (
					<DataTable
						caption={`Deliveries of ${event.type}`}
						columns={DELIVERY_COLUMNS}
						rows={deliveries.map((delivery) => [
							<CrossLink
								key="endpoint"
								to="webhooks"
								navigate={navigate}
								title={delivery.url}
							>
								{hostOf(delivery.url)}
							</CrossLink>,
							<StatusBadge key="status" status={delivery.status} />,
							delivery.statusCode === null ? (
								<Muted key="code">—</Muted>
							) : (
								<Badge
									key="code"
									tone={
										delivery.statusCode >= 200 && delivery.statusCode < 300
											? "success"
											: "danger"
									}
								>
									{delivery.statusCode}
								</Badge>
							),
							delivery.attempts,
							delivery.responseTimeMs === null ? (
								<Muted key="duration">—</Muted>
							) : (
								`${delivery.responseTimeMs} ms`
							),
							<Muted key="created">{formatTime(delivery.createdAt)}</Muted>,
						])}
					/>
				)}
			</Card>

			<Card title="Payload">
				<JsonBlock code={event.payload} />
			</Card>
		</div>
	);
}

export function EventsView({ navigate }: ViewProps) {
	const [term, setTerm] = useState("");
	const [openId, setOpenId] = useState<string | null>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const returnTo = useRef<string | null>(null);

	const needle = term.trim().toLowerCase();
	const rows = useMemo(
		() =>
			needle === ""
				? EVENTS
				: EVENTS.filter((event) => event.type.toLowerCase().includes(needle)),
		[needle],
	);

	const open =
		openId === null ? undefined : EVENTS.find((event) => event.id === openId);

	useEffect(() => {
		if (openId !== null || returnTo.current === null) return;
		const index = rows.findIndex((event) => event.id === returnTo.current);
		returnTo.current = null;
		if (index === -1) return;
		listRef.current
			?.querySelector<HTMLButtonElement>(
				`tbody tr:nth-child(${index + 1}) button`,
			)
			?.focus();
	}, [openId, rows]);

	if (open !== undefined) {
		return (
			<div className="flex size-full min-h-0 flex-col">
				<EventDetail
					event={open}
					navigate={navigate}
					onBack={() => {
						returnTo.current = open.id;
						setOpenId(null);
					}}
				/>
			</div>
		);
	}

	return (
		<div className="flex size-full min-h-0 flex-col">
			<ViewHeader title="Events">
				<span className="relative flex min-w-0 items-center">
					<Icon
						name="search"
						className="pointer-events-none absolute left-2 text-fd-muted-foreground"
					/>
					<input
						ref={inputRef}
						value={term}
						onChange={(event) => setTerm(event.target.value)}
						placeholder="Filter by event type"
						aria-label="Filter events by type"
						autoComplete="off"
						spellCheck={false}
						className="h-6 w-36 min-w-0 rounded-md border border-fd-border bg-fd-card pr-7 pl-6 font-mono text-[10.5px] text-fd-foreground placeholder:font-sans placeholder:text-fd-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand @min-[30rem]:w-52"
					/>
					{term === "" ? null : (
						<span className="absolute right-0">
							<Button
								variant="ghost"
								size="icon"
								label="Clear type filter"
								onClick={() => {
									setTerm("");
									inputRef.current?.focus();
								}}
							>
								<Icon name="close" />
							</Button>
						</span>
					)}
				</span>
			</ViewHeader>

			<div ref={listRef} className="min-h-0 flex-1 overflow-auto px-3 pb-3">
				{rows.length === 0 ? (
					<div className="flex flex-col items-center gap-1.5 rounded-lg border border-fd-border px-4 py-10 text-center">
						<p className="text-[12px] font-medium">
							No events match “{term.trim()}”
						</p>
						<p className="text-[11px] text-fd-muted-foreground">
							Filtered by type “{term.trim()}”.
						</p>
						<Button size="sm" onClick={() => setTerm("")} className="mt-1">
							Clear filters
						</Button>
					</div>
				) : (
					<DataTable
						caption="Events"
						columns={LIST_COLUMNS}
						onOpen={(index) => {
							const event = rows[index];
							if (event !== undefined) setOpenId(event.id);
						}}
						openLabel={(index) => {
							const event = rows[index];
							return event === undefined
								? "Open event"
								: `Open ${event.type} event`;
						}}
						rows={rows.map((event) => {
							const deliveries = deliveriesOf(event);
							const last = deliveries[0];
							const failed = failedAttempts(deliveries);
							const object = objectOf(event.objectId);
							return [
								<span key="type" className="font-medium" translate="no">
									{event.type}
								</span>,
								<span
									key="object"
									className="text-fd-muted-foreground"
									translate="no"
								>
									<CrossLink
										to={object?.route}
										navigate={navigate}
										title={object?.type}
									>
										{shortId(event.objectId)}
									</CrossLink>
								</span>,
								last === undefined ? (
									<Muted key="delivery">—</Muted>
								) : (
									<StatusBadge key="delivery" status={last.status} />
								),
								failed > 0 ? (
									<Badge key="failed" tone="danger">
										{failed}
									</Badge>
								) : (
									<Muted key="failed">0</Muted>
								),
								<Muted key="id">{shortId(event.id)}</Muted>,
								<Muted key="created">{formatTime(event.createdAt)}</Muted>,
							];
						})}
					/>
				)}
			</div>
		</div>
	);
}
