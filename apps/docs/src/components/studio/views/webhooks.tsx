"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, Ref } from "react";

import { cn } from "@/components/landing/kit/cn";

import { DELIVERIES, EVENTS } from "../fixture";
import type { Delivery, DeliveryStatus, Tone, ViewProps } from "../types";
import {
	Badge,
	Button,
	DataTable,
	Icon,
	JsonBlock,
	Mono,
	ViewHeader,
	formatTime,
	shortId,
	useLatency,
} from "../ui";
import type { TableColumn } from "../ui";

const RETRY_WARNING =
	"Retry re-queues this delivery to the same endpoint. It does not cancel any pending automatic retry — the endpoint may receive this event more than once, and consumers are expected to deduplicate on the event's idempotency key.";

const STATUS_ORDER: readonly DeliveryStatus[] = [
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"RETRYING",
];

const STATUS_LABELS = {
	PENDING: "Pending",
	PROCESSING: "Sending",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	RETRYING: "Retrying",
} as const satisfies Record<DeliveryStatus, string>;

const STATUS_TONES = {
	PENDING: "neutral",
	PROCESSING: "neutral",
	SUCCEEDED: "success",
	FAILED: "danger",
	RETRYING: "warning",
} as const satisfies Record<DeliveryStatus, Tone>;

const TRIGGER_LABELS = {
	SYSTEM: "Automatic",
	MANUAL: "Manual",
	RETRY: "Retry",
} as const satisfies Record<Delivery["trigger"], string>;

const ALL = "all";
type StatusFilter = DeliveryStatus | typeof ALL;

const COUNT = new Intl.NumberFormat("en-US");
const MILLISECONDS = new Intl.NumberFormat("en-US", {
	maximumFractionDigits: 0,
});
const SECONDS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** What the replica's endpoint answers when the re-queued delivery goes out. */
const RETRY_RESULT = {
	statusCode: 200,
	responseTimeMs: 184,
	responseBody: '{"received":true}',
} as const;

const FOCUS_RING =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const COLUMNS: readonly TableColumn[] = [
	{ label: "Event" },
	{ label: "Endpoint", className: "hidden @min-[34rem]:table-cell" },
	{ label: "Status" },
	{ label: "Code" },
	{ label: "Attempts", className: "hidden text-right @min-[24rem]:table-cell" },
	{ label: "Duration", className: "hidden text-right @min-[40rem]:table-cell" },
	{ label: "Created", className: "hidden @min-[28rem]:table-cell" },
];

const hostOf = (url: string): string => {
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname}`;
	} catch {
		return url;
	}
};

const formatDuration = (ms: number | null): string => {
	if (ms === null) return "—";
	return ms < 1_000
		? `${MILLISECONDS.format(ms)} ms`
		: `${SECONDS.format(ms / 1_000)} s`;
};

const codeTone = (code: number): Tone => {
	if (code >= 200 && code < 300) return "success";
	if (code >= 400 && code < 600) return "danger";
	return "neutral";
};

const prettyJson = (text: string): string => {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
};

function StatusBadge({ status }: { status: DeliveryStatus }) {
	return <Badge tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge>;
}

function CodeBadge({ code }: { code: number | null }) {
	if (code === null) {
		return <span className="text-fd-muted-foreground">—</span>;
	}
	return <Badge tone={codeTone(code)}>{code}</Badge>;
}

function PauseGlyph() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			className="size-3 shrink-0"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
		>
			<path d="M5.5 3.5v9M10.5 3.5v9" />
		</svg>
	);
}

type FocusTarget = "heading" | "retry" | "opener";

export function WebhooksView({
	navigate,
	initialDeliveryId,
}: ViewProps & { initialDeliveryId?: string }) {
	const [deliveries, setDeliveries] = useState<readonly Delivery[]>(DELIVERIES);
	const [filter, setFilter] = useState<StatusFilter>(ALL);
	const [live, setLive] = useState(true);
	const [selectedId, setSelectedId] = useState<string | null>(
		initialDeliveryId ?? null,
	);
	const [confirming, setConfirming] = useState(false);
	const [pending, setPending] = useState(false);
	const [announcement, setAnnouncement] = useState("");
	const latency = useLatency();
	const tabsId = useId();

	const listRef = useRef<HTMLElement>(null);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const retryRef = useRef<HTMLButtonElement>(null);
	const openerRef = useRef<HTMLElement | null>(null);
	const confirmingRef = useRef(false);
	const focusNext = useRef<FocusTarget | null>(null);

	useEffect(() => {
		const target = focusNext.current;
		if (target === null) return;
		focusNext.current = null;
		if (target === "heading") {
			headingRef.current?.focus();
		} else if (target === "retry") {
			(retryRef.current ?? headingRef.current)?.focus();
		} else if (openerRef.current?.isConnected) {
			openerRef.current.focus();
		} else {
			listRef.current?.focus();
		}
	});

	const visible =
		filter === ALL
			? deliveries
			: deliveries.filter((delivery) => delivery.status === filter);
	const selected =
		selectedId === null
			? undefined
			: deliveries.find((delivery) => delivery.id === selectedId);
	const selectedIndex = visible.findIndex(
		(delivery) => delivery.id === selectedId,
	);
	const payload =
		selected === undefined
			? undefined
			: EVENTS.find((event) => event.id === selected.eventId)?.payload;

	const setConfirmOpen = (open: boolean): void => {
		confirmingRef.current = open;
		setConfirming(open);
	};

	const openDelivery = (index: number): void => {
		const delivery = visible[index];
		if (delivery === undefined) return;
		const active = document.activeElement;
		openerRef.current =
			active instanceof HTMLElement && listRef.current?.contains(active)
				? active
				: null;
		setSelectedId(delivery.id);
		focusNext.current = "heading";
	};

	const closeDelivery = (): void => {
		setConfirmOpen(false);
		setSelectedId(null);
		focusNext.current = "opener";
	};

	const cancelRetry = (): void => {
		setConfirmOpen(false);
		focusNext.current = "retry";
	};

	const confirmRetry = (): void => {
		if (selected === undefined || pending) return;
		const { id } = selected;
		const update = (patch: (delivery: Delivery) => Partial<Delivery>): void =>
			setDeliveries((list) =>
				list.map((delivery) =>
					delivery.id === id ? { ...delivery, ...patch(delivery) } : delivery,
				),
			);
		setPending(true);
		latency(400, () => {
			// The retry button unmounts once the status leaves FAILED, so focus lands on the heading.
			const focusWasHere =
				confirmingRef.current || document.activeElement === retryRef.current;
			update(() => ({ status: "PENDING" }));
			setPending(false);
			setConfirmOpen(false);
			if (focusWasHere) focusNext.current = "heading";
			setAnnouncement(`Delivery re-queued. Status ${STATUS_LABELS.PENDING}.`);
			latency(700, () => {
				update(() => ({ status: "PROCESSING" }));
				latency(700, () => {
					update((delivery) => ({
						...RETRY_RESULT,
						status: "SUCCEEDED",
						attempts: delivery.attempts + 1,
					}));
					setAnnouncement(
						`Delivery succeeded. Response ${RETRY_RESULT.statusCode} in ${formatDuration(RETRY_RESULT.responseTimeMs)}.`,
					);
				});
			});
		});
	};

	const rows = visible.map((delivery) => [
		delivery.eventType,
		<span
			key="endpoint"
			title={delivery.url}
			className="block max-w-[14rem] truncate text-fd-muted-foreground"
		>
			{hostOf(delivery.url)}
		</span>,
		<StatusBadge key="status" status={delivery.status} />,
		<CodeBadge key="code" code={delivery.statusCode} />,
		COUNT.format(delivery.attempts),
		<span key="duration" className="text-fd-muted-foreground">
			{formatDuration(delivery.responseTimeMs)}
		</span>,
		<span key="created" className="text-fd-muted-foreground">
			{formatTime(delivery.createdAt)}
		</span>,
	]);

	return (
		<div className="@container relative flex size-full min-h-0 flex-col">
			<ViewHeader
				title="Webhooks"
				tabs={["Endpoints", "Deliveries"]}
				activeTab={1}
				tabsId={tabsId}
			>
				<select
					aria-label="Filter by status"
					value={filter}
					onChange={(event) => {
						const value = event.target.value;
						setFilter(STATUS_ORDER.find((status) => status === value) ?? ALL);
					}}
					className={cn(
						"h-6 rounded-md border border-fd-border bg-fd-card px-1.5 text-[10.5px] text-fd-foreground",
						FOCUS_RING,
					)}
				>
					<option value={ALL}>All statuses</option>
					{STATUS_ORDER.map((status) => (
						<option key={status} value={status}>
							{STATUS_LABELS[status]}
						</option>
					))}
				</select>
				<span className="hidden items-center gap-1.5 @min-[30rem]:inline-flex">
					<Button onClick={() => setLive((on) => !on)}>
						{live ? <PauseGlyph /> : <Icon name="play" />}
						{live ? "Pause live deliveries" : "Watch live deliveries"}
					</Button>
					<span
						role="status"
						className="inline-flex items-center gap-1 text-[10px] text-fd-muted-foreground"
					>
						<span
							aria-hidden="true"
							className={cn(
								"size-1.5 rounded-full",
								live
									? "bg-[var(--senly-color-success)]"
									: "bg-fd-muted-foreground/40",
							)}
						/>
						{live ? "Live" : "Paused"}
					</span>
				</span>
			</ViewHeader>

			<div
				role="tabpanel"
				id={`${tabsId}-panel`}
				aria-labelledby={`${tabsId}-tab-1`}
				className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-fd-border @min-[48rem]:flex-row @min-[48rem]:overflow-hidden"
			>
				<section
					ref={listRef}
					tabIndex={-1}
					aria-label="Deliveries"
					className="@container min-w-0 focus:outline-none @min-[48rem]:min-h-0 @min-[48rem]:flex-1 @min-[48rem]:overflow-y-auto"
				>
					{visible.length === 0 ? (
						<div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
							<p className="text-[12px] font-medium">
								No deliveries match these filters
							</p>
							<p className="text-[11px] text-fd-muted-foreground">
								Filtered by status {filter === ALL ? "" : STATUS_LABELS[filter]}
								.
							</p>
							<Button size="sm" onClick={() => setFilter(ALL)}>
								Clear filters
							</Button>
						</div>
					) : (
						<DataTable
							caption="Deliveries"
							columns={COLUMNS}
							rows={rows}
							onOpen={openDelivery}
							openLabel={(index) => {
								const delivery = visible[index];
								return delivery === undefined
									? "Open delivery"
									: `Open ${delivery.eventType} delivery to ${hostOf(delivery.url)}`;
							}}
							selected={selectedIndex === -1 ? undefined : selectedIndex}
						/>
					)}
				</section>

				{selected === undefined ? null : (
					<DeliveryDetail
						delivery={selected}
						payload={payload}
						headingRef={headingRef}
						retryRef={retryRef}
						onRetry={() => setConfirmOpen(true)}
						onClose={closeDelivery}
						onOpenEvent={
							navigate === undefined ? undefined : () => navigate("events")
						}
					/>
				)}
			</div>

			{confirming && selected !== undefined ? (
				<RetryDialog
					pending={pending}
					onCancel={cancelRetry}
					onConfirm={confirmRetry}
				/>
			) : null}

			<p aria-live="polite" className="sr-only">
				{announcement}
			</p>
		</div>
	);
}

function DeliveryDetail({
	delivery,
	payload,
	headingRef,
	retryRef,
	onRetry,
	onClose,
	onOpenEvent,
}: {
	delivery: Delivery;
	payload: string | undefined;
	headingRef: Ref<HTMLHeadingElement>;
	retryRef: Ref<HTMLButtonElement>;
	onRetry: () => void;
	onClose: () => void;
	onOpenEvent?: () => void;
}) {
	const headingId = useId();
	const host = hostOf(delivery.url);

	return (
		<section
			aria-labelledby={headingId}
			className="@container min-w-0 shrink-0 border-t border-fd-border @min-[48rem]:min-h-0 @min-[48rem]:w-[46%] @min-[48rem]:overflow-y-auto @min-[48rem]:border-t-0 @min-[48rem]:border-l"
		>
			<div className="flex items-start gap-2 px-3 pt-3">
				<div className="min-w-0 flex-1">
					<h3
						ref={headingRef}
						id={headingId}
						tabIndex={-1}
						className={cn("truncate text-[13px] font-semibold", FOCUS_RING)}
					>
						{delivery.eventType}
					</h3>
					<div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-fd-muted-foreground">
						<StatusBadge status={delivery.status} />
						{delivery.statusCode === null ? null : (
							<CodeBadge code={delivery.statusCode} />
						)}
						<span className="min-w-0 truncate">to {host}</span>
						<span>Created {formatTime(delivery.createdAt)}</span>
					</div>
					<Mono className="mt-1 block text-[10.5px] text-fd-muted-foreground">
						{shortId(delivery.id)}
					</Mono>
				</div>
				<Button
					size="icon"
					variant="ghost"
					label="Close delivery"
					onClick={onClose}
				>
					<Icon name="close" />
				</Button>
			</div>

			{/* As real Studio: only a failed or retrying delivery can be re-queued. */}
			{delivery.status === "FAILED" || delivery.status === "RETRYING" ? (
				<div className="px-3 pt-3">
					<Button ref={retryRef} onClick={onRetry}>
						<Icon name="retry" />
						Retry delivery
					</Button>
				</div>
			) : null}

			<div className="mx-3 mt-3 rounded-md border border-fd-border p-3">
				<h4 className="text-[11.5px] font-semibold">Details</h4>
				<dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2.5 @min-[22rem]:grid-cols-2">
					<Field label="Attempts">{COUNT.format(delivery.attempts)}</Field>
					<Field label="Trigger">{TRIGGER_LABELS[delivery.trigger]}</Field>
					<Field label="Duration">
						{formatDuration(delivery.responseTimeMs)}
					</Field>
					<Field label="Event">
						{onOpenEvent === undefined ? (
							<Mono>{delivery.eventType}</Mono>
						) : (
							<button
								type="button"
								onClick={onOpenEvent}
								title={delivery.eventId}
								className={cn(
									"inline-flex min-h-6 max-w-full items-center truncate rounded font-mono underline decoration-fd-border underline-offset-2 hover:decoration-fd-foreground",
									FOCUS_RING,
								)}
							>
								{delivery.eventType}
							</button>
						)}
					</Field>
					<Field label="Endpoint">{host}</Field>
					<Field label="URL" full>
						<Mono className="break-all">{delivery.url}</Mono>
					</Field>
				</dl>
			</div>

			{payload === undefined && delivery.responseBody === null ? null : (
				<div className="mx-3 mt-3 mb-3 rounded-md border border-fd-border p-3">
					<h4 className="text-[11.5px] font-semibold">Raw data</h4>
					{payload === undefined ? null : (
						<>
							<h5 className="mt-2 text-[10.5px] text-fd-muted-foreground">
								Payload
							</h5>
							<JsonBlock code={prettyJson(payload)} className="mt-1 max-h-60" />
						</>
					)}
					{delivery.responseBody === null ? null : (
						<>
							<h5 className="mt-3 text-[10.5px] text-fd-muted-foreground">
								Response body
							</h5>
							<JsonBlock
								code={prettyJson(delivery.responseBody)}
								className="mt-1 max-h-40"
							/>
						</>
					)}
				</div>
			)}
		</section>
	);
}

function Field({
	label,
	full = false,
	children,
}: {
	label: string;
	full?: boolean;
	children: ReactNode;
}) {
	return (
		<div className={cn("min-w-0", full && "@min-[22rem]:col-span-2")}>
			<dt className="text-[10px] text-fd-muted-foreground">{label}</dt>
			<dd className={cn("mt-0.5 text-[11.5px]", !full && "truncate")}>
				{children}
			</dd>
		</div>
	);
}

function RetryDialog({
	pending,
	onCancel,
	onConfirm,
}: {
	pending: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const titleId = useId();
	const bodyId = useId();
	const cancelRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		cancelRef.current?.focus();
	}, []);

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			onCancel();
			return;
		}
		if (event.key !== "Tab") return;
		const items = Array.from(
			event.currentTarget.querySelectorAll<HTMLElement>("button"),
		);
		const first = items[0];
		const last = items[items.length - 1];
		if (first === undefined || last === undefined) return;
		const active = document.activeElement;
		if (
			event.shiftKey &&
			(active === first || active === event.currentTarget)
		) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && active === last) {
			event.preventDefault();
			first.focus();
		}
	};

	return (
		<div
			className="absolute inset-0 z-20 grid place-items-center bg-fd-foreground/15 p-3"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) event.preventDefault();
			}}
		>
			<div
				role="alertdialog"
				aria-modal="true"
				aria-labelledby={titleId}
				aria-describedby={bodyId}
				tabIndex={-1}
				onKeyDown={onKeyDown}
				className="w-full max-w-sm rounded-lg border border-fd-border bg-fd-card p-4 shadow-lg outline-none"
			>
				<h4 id={titleId} className="text-[13px] font-semibold">
					Retry this delivery?
				</h4>
				<p
					id={bodyId}
					className="mt-1.5 text-[11.5px] leading-relaxed text-fd-muted-foreground"
				>
					{RETRY_WARNING}
				</p>
				<div className="mt-4 flex justify-end gap-2">
					<Button ref={cancelRef} onClick={onCancel}>
						Cancel
					</Button>
					{/* Not `disabled` while pending: a disabled button drops focus out of the trap. */}
					<Button variant="primary" onClick={pending ? undefined : onConfirm}>
						{pending ? "Retrying…" : "Retry delivery"}
					</Button>
				</div>
			</div>
		</div>
	);
}
