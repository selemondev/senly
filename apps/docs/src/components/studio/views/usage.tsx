"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode, RefObject } from "react";

import { cn } from "@/components/landing/kit/cn";

import { CUSTOMERS, FEATURED_CUSTOMER, METERS, USAGE_EVENTS } from "../fixture";
import type { Meter, UsageEvent, ViewProps } from "../types";
import {
	Badge,
	Button,
	DataTable,
	Icon,
	Mono,
	Muted,
	ViewHeader,
	formatTime,
	shortId,
	useLatency,
} from "../ui";
import type { TableColumn } from "../ui";

interface UsageViewProps extends ViewProps {
	initialMeterId?: string;
}

const STATUS_FILTERS = ["all", "active", "inactive"] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number];

const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const FIELD =
	"h-7 w-full rounded-md border border-fd-border bg-fd-card px-2 text-[12px] text-fd-foreground";

const STATUS_LABELS = {
	all: "All statuses",
	active: "Active",
	inactive: "Inactive",
} as const satisfies Record<StatusFilter, string>;

const TABS = ["Meters", "Events"] as const;

const DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
const COUNT = new Intl.NumberFormat("en-US");

const customerName = (id: string): string =>
	CUSTOMERS.find((customer) => customer.id === id)?.name ?? shortId(id);

const meterFor = (id: string): Meter | undefined =>
	METERS.find((meter) => meter.id === id);

const AGGREGATION_LABELS = {
	count: "Count",
	sum: "Sum",
	max: "Max",
} as const satisfies Record<Meter["aggregation"], string>;

/** "Count", or "Sum of" plus the property, which renders in mono. */
const meterAggregation = (
	meter: Meter,
): { label: string; property: string | null } =>
	meter.property === null || meter.aggregation === "count"
		? { label: AGGREGATION_LABELS[meter.aggregation], property: null }
		: {
				label: `${AGGREGATION_LABELS[meter.aggregation]} of`,
				property: meter.property,
			};

const aggregate = (meter: Meter, events: readonly UsageEvent[]): number => {
	const own = events.filter((event) => event.meterId === meter.id);
	switch (meter.aggregation) {
		case "count":
			return own.length;
		case "max":
			return own.reduce((max, event) => Math.max(max, event.quantity), 0);
		case "sum":
			return own.reduce((sum, event) => sum + event.quantity, 0);
	}
};

const quantityProperty = (meter: Meter): string => meter.property ?? "quantity";

type Period = { from: string; to: string };

const DAY_MS = 86_400_000;

// The fixture carries no credit grants, so nothing is credited.
const CREDITED = 0;

// Sample events sit in one month. The demo clock runs just after the latest one, so recorded
// events land in that month whatever the visitor's real date is.
const SAMPLE_LATEST = USAGE_EVENTS.reduce(
	(latest, event) => Math.max(latest, Date.parse(event.timestamp)),
	Date.parse("2026-10-01T00:00:00.000Z"),
);

const SAMPLE_PERIOD: Period = (() => {
	const latest = new Date(SAMPLE_LATEST);
	const year = latest.getUTCFullYear();
	const month = latest.getUTCMonth();
	return {
		from: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
		to: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10),
	};
})();

const isCalendarDay = (day: string): boolean =>
	/^\d{4}-\d{2}-\d{2}$/.test(day) &&
	new Date(`${day}T00:00:00.000Z`).toISOString().startsWith(day);

/** Copy from the real usage card's period checks. */
const periodErrors = (period: Period) => {
	const from = isCalendarDay(period.from) ? undefined : "Enter a date";
	const to = !isCalendarDay(period.to)
		? "Enter a date"
		: from === undefined && period.to < period.from
			? "Choose a To date on or after the From date"
			: undefined;
	return { from, to };
};

/** The meter's aggregation over one customer's events, `to` day included. */
const measured = (
	meter: Meter,
	events: readonly UsageEvent[],
	customerId: string,
	period: Period,
): number => {
	const start = Date.parse(`${period.from}T00:00:00.000Z`);
	const end = Date.parse(`${period.to}T00:00:00.000Z`) + DAY_MS;
	return aggregate(
		meter,
		events.filter((event) => {
			const at = Date.parse(event.timestamp);
			return event.customerId === customerId && at >= start && at < end;
		}),
	);
};

const METER_COLUMNS: readonly TableColumn[] = [
	{ label: "Name" },
	{
		label: "Event name",
		mono: true,
		className: "hidden @min-[30rem]:table-cell",
	},
	{ label: "Aggregation", className: "hidden @min-[24rem]:table-cell" },
	{ label: "Status" },
	{ label: "Created", className: "hidden @min-[36rem]:table-cell" },
];

const EVENT_COLUMNS: readonly TableColumn[] = [
	{ label: "Customer" },
	{
		label: "Event name",
		mono: true,
		className: "hidden @min-[30rem]:table-cell",
	},
	{ label: "Quantity", className: "text-right tabular-nums" },
	{ label: "Timestamp" },
	{ label: "ID", mono: true, className: "hidden @min-[38rem]:table-cell" },
];

const RECENT_COLUMNS: readonly TableColumn[] = [
	{ label: "Customer" },
	{
		label: "Properties",
		mono: true,
		className: "hidden @min-[24rem]:table-cell",
	},
	{ label: "Timestamp" },
];

function MeterStatusBadge({ active }: { active: boolean }) {
	return (
		<Badge tone={active ? "success" : "neutral"}>
			{active ? "Active" : "Inactive"}
		</Badge>
	);
}

function Aggregation({ meter }: { meter: Meter }) {
	const { label, property } = meterAggregation(meter);
	return property === null ? (
		<>{label}</>
	) : (
		<>
			{label}{" "}
			<span className="font-mono text-fd-muted-foreground" translate="no">
				{property}
			</span>
		</>
	);
}

export function UsageView({ initialMeterId }: UsageViewProps) {
	const [tab, setTab] = useState(0);
	const tabsId = useId();
	const panelProps = {
		role: "tabpanel",
		id: `${tabsId}-panel`,
		"aria-labelledby": `${tabsId}-tab-${tab}`,
		tabIndex: 0,
		className: cn(
			"min-h-0 flex-1 overflow-auto px-3 pb-3",
			"focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
		),
	};
	const [usageCustomer, setUsageCustomer] = useState(FEATURED_CUSTOMER.id);
	const [period, setPeriod] = useState<Period>(SAMPLE_PERIOD);
	const [openId, setOpenId] = useState<string | null>(() =>
		meterFor(initialMeterId ?? "") === undefined
			? null
			: (initialMeterId ?? null),
	);
	const [status, setStatus] = useState<StatusFilter>("all");
	const [events, setEvents] = useState<readonly UsageEvent[]>(USAGE_EVENTS);
	const [recording, setRecording] = useState(false);
	const [announcement, setAnnouncement] = useState("");
	const rootRef = useRef<HTMLDivElement>(null);
	const backRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const focusBack = useRef(false);
	const returnTo = useRef<string | null>(null);

	const open = openId === null ? undefined : meterFor(openId);

	// Opening or closing unmounts the focused control, so focus moves to its counterpart.
	useEffect(() => {
		if (open !== undefined) {
			if (!focusBack.current) return;
			focusBack.current = false;
			backRef.current?.focus({ preventScroll: true });
			return;
		}
		const id = returnTo.current;
		if (id === null) return;
		returnTo.current = null;
		rootRef.current
			?.querySelector<HTMLElement>(`[data-meter-open="${id}"]`)
			?.closest("button")
			?.focus({ preventScroll: true });
	}, [open]);

	const nextTimestamp = new Date(
		events.reduce(
			(latest, event) => Math.max(latest, Date.parse(event.timestamp)),
			SAMPLE_LATEST,
		) + 60_000,
	).toISOString();

	const record = (event: UsageEvent) => {
		const next = [event, ...events];
		setEvents(next);
		const meter = meterFor(event.meterId);
		const errors = periodErrors(period);
		const shown =
			meter !== undefined &&
			event.customerId === usageCustomer &&
			errors.from === undefined &&
			errors.to === undefined;
		setAnnouncement(
			shown
				? `Usage event recorded. Billable for ${customerName(usageCustomer)} on ${meter.name} is now ${COUNT.format(Math.max(0, measured(meter, next, usageCustomer, period) - CREDITED))}.`
				: "Usage event recorded.",
		);
	};

	const recordButton = (disabled: boolean) => (
		<Button
			ref={triggerRef}
			variant="primary"
			size="sm"
			disabled={disabled}
			onClick={() => setRecording(true)}
		>
			<Icon name="plus" />
			Record usage event
		</Button>
	);

	let body: ReactNode;
	if (open !== undefined) {
		body = (
			<MeterDetail
				meter={open}
				events={events}
				customerId={usageCustomer}
				onCustomer={setUsageCustomer}
				period={period}
				onPeriod={setPeriod}
				backRef={backRef}
				recordButton={recordButton(!open.active)}
				onBack={() => {
					returnTo.current = open.id;
					setOpenId(null);
				}}
			/>
		);
	} else if (tab === 1) {
		body = (
			<>
				<ViewHeader
					title="Usage"
					tabs={TABS}
					activeTab={tab}
					onTab={setTab}
					tabsId={tabsId}
				>
					{recordButton(false)}
				</ViewHeader>
				<div {...panelProps}>
					<DataTable
						caption="Usage events"
						columns={EVENT_COLUMNS}
						rows={events.map((event) => [
							customerName(event.customerId),
							meterFor(event.meterId)?.eventName ?? "",
							COUNT.format(event.quantity),
							<Muted key="timestamp">{formatTime(event.timestamp)}</Muted>,
							<span
								key="id"
								title={event.id}
								className="text-fd-muted-foreground"
							>
								{shortId(event.id)}
							</span>,
						])}
					/>
				</div>
			</>
		);
	} else {
		const meters =
			status === "all"
				? METERS
				: METERS.filter((meter) => meter.active === (status === "active"));
		body = (
			<>
				<ViewHeader
					title="Usage"
					tabs={TABS}
					activeTab={tab}
					onTab={setTab}
					tabsId={tabsId}
				>
					<select
						aria-label="Filter by status"
						value={status}
						onChange={(event) => {
							const value = event.target.value;
							setStatus(
								STATUS_FILTERS.find((option) => option === value) ?? "all",
							);
						}}
						className={cn(
							"h-6 rounded-md border border-fd-border bg-fd-card px-1.5 text-[10.5px] text-fd-foreground",
							FOCUS,
						)}
					>
						{STATUS_FILTERS.map((option) => (
							<option key={option} value={option}>
								{STATUS_LABELS[option]}
							</option>
						))}
					</select>
				</ViewHeader>
				<div {...panelProps}>
					{meters.length === 0 ? (
						<div className="flex flex-col items-start gap-2 rounded-lg border border-fd-border p-4 text-[12px]">
							<p className="font-medium">No meters match these filters</p>
							<p className="text-[11px] text-fd-muted-foreground">
								Filtered by status {STATUS_LABELS[status]}.
							</p>
							<button
								type="button"
								onClick={() => setStatus("all")}
								className={cn(
									"h-6 rounded-md border border-fd-border bg-fd-card px-2 text-[10.5px]",
									FOCUS,
								)}
							>
								Clear filters
							</button>
						</div>
					) : (
						<DataTable
							caption="Meters"
							columns={METER_COLUMNS}
							rows={meters.map((meter) => [
								<span key="name" data-meter-open={meter.id}>
									{meter.name}
								</span>,
								<span key="event" translate="no">
									{meter.eventName}
								</span>,
								<Aggregation key="aggregation" meter={meter} />,
								<MeterStatusBadge key="status" active={meter.active} />,
								<Muted key="created">
									{DATE.format(new Date(meter.createdAt))}
								</Muted>,
							])}
							onOpen={(index) => {
								const meter = meters[index];
								if (meter === undefined) return;
								focusBack.current = true;
								setOpenId(meter.id);
							}}
							openLabel={(index) => `Open meter ${meters[index]?.name ?? ""}`}
						/>
					)}
				</div>
			</>
		);
	}

	return (
		<div ref={rootRef} className="flex size-full min-h-0 flex-col">
			{body}
			<p
				role="status"
				aria-live="polite"
				className={cn(
					"shrink-0 border-t border-fd-border px-3 py-1.5 text-[10.5px] text-fd-muted-foreground",
					announcement === "" && "sr-only",
				)}
			>
				{announcement}
			</p>
			{recording ? (
				<RecordDialog
					defaultMeterId={
						open?.active === true
							? open.id
							: (METERS.find((meter) => meter.active)?.id ?? "")
					}
					defaultCustomerId={usageCustomer}
					timestamp={nextTimestamp}
					onRecord={record}
					onClosed={() => {
						setRecording(false);
						triggerRef.current?.focus({ preventScroll: true });
					}}
				/>
			) : null}
		</div>
	);
}

function MeterDetail({
	meter,
	events,
	customerId,
	onCustomer,
	period,
	onPeriod,
	backRef,
	recordButton,
	onBack,
}: {
	meter: Meter;
	events: readonly UsageEvent[];
	customerId: string;
	onCustomer: (customerId: string) => void;
	period: Period;
	onPeriod: (period: Period) => void;
	backRef: RefObject<HTMLButtonElement | null>;
	recordButton: ReactNode;
	onBack: () => void;
}) {
	const own = events.filter((event) => event.meterId === meter.id);
	const property = quantityProperty(meter);

	return (
		<>
			<div className="flex h-11 shrink-0 items-center px-3">
				<button
					ref={backRef}
					type="button"
					onClick={onBack}
					className={cn(
						"inline-flex h-6 items-center gap-1 rounded-md px-1 text-[11px] text-fd-muted-foreground hover:text-fd-foreground",
						FOCUS,
					)}
				>
					<Icon name="arrow-right" className="rotate-180" />
					Meters
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-[15px] font-semibold">{meter.name}</h3>
					<MeterStatusBadge active={meter.active} />
					<div className="ml-auto">{recordButton}</div>
				</div>
				<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10.5px] text-fd-muted-foreground">
					<Mono>{meter.eventName}</Mono>
					<span>Created {DATE.format(new Date(meter.createdAt))}</span>
					<IdChip id={meter.id} label="Copy meter id" />
				</div>

				<div className="mt-3 flex flex-col gap-3">
					<UsageForCustomer
						meter={meter}
						events={events}
						customerId={customerId}
						onCustomer={onCustomer}
						period={period}
						onPeriod={onPeriod}
					/>

					<Card title="Details">
						<dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 px-3 pb-3 @min-[24rem]:grid-cols-2">
							<Field label="Event name">
								<Mono>{meter.eventName}</Mono>
							</Field>
							<Field label="Aggregation">
								<Aggregation meter={meter} />
							</Field>
						</dl>
					</Card>

					<Card title="Recent events">
						<div className="px-3 pb-3">
							{own.length === 0 ? (
								<p className="text-[11px] text-fd-muted-foreground">
									No usage events for this meter yet.
								</p>
							) : (
								<DataTable
									caption={`Recent events for ${meter.name}`}
									columns={RECENT_COLUMNS}
									rows={own.map((event) => [
										<span key="customer" className="flex flex-col">
											{customerName(event.customerId)}
											<span className="font-mono text-[10px] text-fd-muted-foreground @min-[24rem]:hidden">
												{property}={event.quantity}
											</span>
										</span>,
										`${property}=${event.quantity}`,
										<Muted key="timestamp">
											{formatTime(event.timestamp)}
										</Muted>,
									])}
								/>
							)}
						</div>
					</Card>
				</div>
			</div>
		</>
	);
}

function UsageForCustomer({
	meter,
	events,
	customerId,
	onCustomer,
	period,
	onPeriod,
}: {
	meter: Meter;
	events: readonly UsageEvent[];
	customerId: string;
	onCustomer: (customerId: string) => void;
	period: Period;
	onPeriod: (period: Period) => void;
}) {
	const customerFieldId = useId();
	const fromFieldId = useId();
	const toFieldId = useId();
	const fromErrorId = useId();
	const toErrorId = useId();
	const errors = periodErrors(period);
	const valid = errors.from === undefined && errors.to === undefined;
	const measuredValue = valid ? measured(meter, events, customerId, period) : 0;
	const figures = [
		{ label: "Measured", value: measuredValue },
		{ label: "Credited", value: CREDITED },
		{ label: "Billable", value: Math.max(0, measuredValue - CREDITED) },
	];

	const dateField = (
		key: keyof Period,
		label: string,
		fieldId: string,
		errorId: string,
	) => {
		const error = errors[key];
		return (
			<div className="flex min-w-0 flex-col gap-1">
				<label htmlFor={fieldId} className="text-[10.5px] font-medium">
					{label}
				</label>
				<input
					id={fieldId}
					type="date"
					value={period[key]}
					aria-invalid={error !== undefined}
					aria-describedby={error === undefined ? undefined : errorId}
					onChange={(event) =>
						onPeriod({ ...period, [key]: event.target.value })
					}
					className={cn(
						FIELD,
						"h-6 text-[11px] tabular-nums",
						error !== undefined && "border-[var(--senly-color-destructive)]",
						FOCUS,
					)}
				/>
				{error === undefined ? null : (
					<p
						id={errorId}
						className="text-[10px] text-[var(--senly-color-destructive)]"
					>
						{error}
					</p>
				)}
			</div>
		);
	};

	return (
		<Card title="Usage for a customer">
			<div className="grid grid-cols-1 gap-2.5 px-3 pb-3 @min-[26rem]:grid-cols-2 @min-[34rem]:grid-cols-[1.4fr_1fr_1fr]">
				<div className="flex min-w-0 flex-col gap-1 @min-[26rem]:col-span-2 @min-[34rem]:col-span-1">
					<label
						htmlFor={customerFieldId}
						className="text-[10.5px] font-medium"
					>
						Customer
					</label>
					<select
						id={customerFieldId}
						value={customerId}
						onChange={(event) => onCustomer(event.target.value)}
						className={cn(FIELD, "h-6 text-[11px]", FOCUS)}
					>
						{CUSTOMERS.map((customer) => (
							<option key={customer.id} value={customer.id}>
								{customer.name}
							</option>
						))}
					</select>
				</div>
				{dateField("from", "From (UTC)", fromFieldId, fromErrorId)}
				{dateField("to", "To (UTC)", toFieldId, toErrorId)}
			</div>
			{valid ? (
				<div className="grid grid-cols-3 gap-2 border-t border-fd-border px-3 py-2.5">
					{figures.map((figure) => (
						<Figure
							key={figure.label}
							label={figure.label}
							value={figure.value}
						/>
					))}
				</div>
			) : (
				<p className="border-t border-fd-border px-3 py-2.5 text-[11px] text-fd-muted-foreground">
					Fix the dates above to see this customer's usage.
				</p>
			)}
		</Card>
	);
}

function Figure({ label, value }: { label: string; value: number }) {
	const labelId = useId();
	return (
		<div
			role="group"
			aria-labelledby={labelId}
			className="flex min-w-0 flex-col gap-0.5"
		>
			<span id={labelId} className="text-[10px] text-fd-muted-foreground">
				{label}
			</span>
			<span className="text-[15px] font-semibold tabular-nums">
				{COUNT.format(value)}
			</span>
		</div>
	);
}

function RecordDialog({
	defaultMeterId,
	defaultCustomerId,
	timestamp,
	onRecord,
	onClosed,
}: {
	defaultMeterId: string;
	defaultCustomerId: string;
	timestamp: string;
	onRecord: (event: UsageEvent) => void;
	onClosed: () => void;
}) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	const quantityRef = useRef<HTMLInputElement>(null);
	const titleId = useId();
	const descriptionId = useId();
	const customerFieldId = useId();
	const meterFieldId = useId();
	const quantityFieldId = useId();
	const quantityHintId = useId();
	const quantityErrorId = useId();
	const timestampFieldId = useId();
	const later = useLatency();
	const [customerId, setCustomerId] = useState(defaultCustomerId);
	const [meterId, setMeterId] = useState(defaultMeterId);
	const [quantity, setQuantity] = useState("120");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	const activeMeters = METERS.filter((meter) => meter.active);
	const meter = meterFor(meterId);

	useEffect(() => {
		dialogRef.current?.showModal();
	}, []);

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (pending || meter === undefined) return;
		const amount = Number(quantity);
		if (quantity.trim() === "" || !Number.isFinite(amount) || amount <= 0) {
			setError("Enter a quantity greater than 0");
			quantityRef.current?.focus();
			return;
		}
		setError(null);
		setPending(true);
		later(400, () => {
			onRecord({
				id: `uev_${crypto.randomUUID()}`,
				meterId: meter.id,
				customerId,
				quantity: amount,
				timestamp,
			});
			dialogRef.current?.close();
		});
	};

	const labelClass = "text-[11px] font-medium";
	const hintClass = "text-[10.5px] text-fd-muted-foreground";

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			aria-describedby={descriptionId}
			onCancel={(event) => {
				if (pending) event.preventDefault();
			}}
			onClose={onClosed}
			className="m-auto w-[min(26rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-auto rounded-xl border border-fd-border bg-fd-card p-0 text-fd-foreground shadow-lg backdrop:bg-black/40"
		>
			<form noValidate onSubmit={submit} className="flex flex-col">
				<div className="flex items-start gap-2 px-4 pt-4">
					<div className="min-w-0 flex-1">
						<h2 id={titleId} className="text-[14px] font-semibold">
							Record usage event
						</h2>
						<p
							id={descriptionId}
							className="mt-1 text-[11.5px] text-fd-muted-foreground"
						>
							Records a test event the way the app would, against an active
							meter.
						</p>
					</div>
					<button
						type="button"
						aria-label="Close"
						disabled={pending}
						onClick={() => dialogRef.current?.close()}
						className={cn(
							"inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fd-muted-foreground hover:bg-fd-muted hover:text-fd-foreground",
							FOCUS,
						)}
					>
						<Icon name="close" />
					</button>
				</div>

				<div className="flex flex-col gap-3 px-4 py-4">
					<div className="flex flex-col gap-1">
						<label htmlFor={customerFieldId} className={labelClass}>
							Customer
						</label>
						<select
							id={customerFieldId}
							value={customerId}
							disabled={pending}
							onChange={(event) => setCustomerId(event.target.value)}
							className={cn(FIELD, FOCUS)}
						>
							{CUSTOMERS.map((customer) => (
								<option key={customer.id} value={customer.id}>
									{customer.name}
								</option>
							))}
						</select>
					</div>

					<div className="flex flex-col gap-1">
						<label htmlFor={meterFieldId} className={labelClass}>
							Event name
						</label>
						<select
							id={meterFieldId}
							value={meterId}
							disabled={pending}
							onChange={(event) => setMeterId(event.target.value)}
							className={cn(FIELD, "font-mono", FOCUS)}
						>
							{activeMeters.map((option) => (
								<option key={option.id} value={option.id}>
									{option.eventName}
								</option>
							))}
						</select>
					</div>

					<div className="flex flex-col gap-1">
						<label htmlFor={quantityFieldId} className={labelClass}>
							Quantity
						</label>
						<input
							ref={quantityRef}
							id={quantityFieldId}
							type="number"
							inputMode="decimal"
							min={0}
							step="any"
							value={quantity}
							disabled={pending}
							aria-invalid={error !== null}
							aria-describedby={
								error === null
									? quantityHintId
									: `${quantityErrorId} ${quantityHintId}`
							}
							onChange={(event) => {
								setQuantity(event.target.value);
								if (error !== null) setError(null);
							}}
							className={cn(
								FIELD,
								"tabular-nums",
								error !== null && "border-[var(--senly-color-destructive)]",
								FOCUS,
							)}
						/>
						{error === null ? null : (
							<p
								id={quantityErrorId}
								className="text-[10.5px] text-[var(--senly-color-destructive)]"
							>
								{error}
							</p>
						)}
						<p id={quantityHintId} className={hintClass}>
							{meter === undefined ? null : (
								<>
									Sent as the <Mono>{quantityProperty(meter)}</Mono> property.
									{meter.aggregation === "count"
										? " A count meter adds 1 per event."
										: null}
								</>
							)}
						</p>
					</div>

					<div className="flex flex-col gap-1">
						<label htmlFor={timestampFieldId} className={labelClass}>
							Timestamp
						</label>
						<input
							id={timestampFieldId}
							type="text"
							readOnly
							value={formatTime(timestamp)}
							className={cn(
								FIELD,
								"bg-fd-muted text-fd-muted-foreground",
								FOCUS,
							)}
						/>
						<p className={hintClass}>
							Set by the demo clock, just after the latest sample event.
						</p>
					</div>
				</div>

				<div className="flex justify-end gap-2 border-t border-fd-border px-4 py-3">
					<Button
						variant="default"
						size="sm"
						disabled={pending}
						onClick={() => dialogRef.current?.close()}
					>
						Cancel
					</Button>
					<Button type="submit" variant="primary" size="sm" disabled={pending}>
						Record event
					</Button>
				</div>
			</form>
		</dialog>
	);
}

function IdChip({ id, label }: { id: string; label: string }) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);

	return (
		<span className="inline-flex min-w-0 max-w-full items-center">
			<button
				type="button"
				title={id}
				aria-label={`${label} ${id}`}
				onClick={() => {
					void navigator.clipboard?.writeText(id).then(
						() => setCopied(true),
						() => setCopied(false),
					);
				}}
				className={cn(
					"inline-flex min-h-6 min-w-0 max-w-full items-center gap-1 rounded-md bg-fd-muted px-1.5 py-0.5 text-left font-mono text-[10px] text-fd-foreground hover:bg-fd-accent",
					FOCUS,
				)}
			>
				<code translate="no" className="min-w-0 break-all">
					{id}
				</code>
				<Icon
					name={copied ? "check" : "copy"}
					className="shrink-0 text-fd-muted-foreground"
				/>
			</button>
			<span className="sr-only" role="status">
				{copied ? "Copied" : ""}
			</span>
		</span>
	);
}

function Card({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="rounded-lg border border-fd-border bg-fd-card">
			<h4 className="px-3 pt-2.5 pb-2 text-[11.5px] font-semibold">{title}</h4>
			{children}
		</section>
	);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<dt className="text-[10px] text-fd-muted-foreground">{label}</dt>
			<dd className="min-w-0 text-[11.5px] break-words">{children}</dd>
		</div>
	);
}
