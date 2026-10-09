"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { cn } from "@/components/landing/kit/cn";

import { CUSTOMERS, INVOICES } from "../fixture";
import type { Invoice, InvoiceStatus, Tone, ViewProps } from "../types";
import {
	Badge,
	DataTable,
	Icon,
	Mono,
	Muted,
	ViewHeader,
	formatMoney,
	shortId,
} from "../ui";
import type { TableColumn } from "../ui";

const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const STATUS_BADGES = {
	DRAFT: { label: "Draft", tone: "neutral" },
	OPEN: { label: "Open", tone: "neutral" },
	PAID: { label: "Paid", tone: "success" },
	VOID: { label: "Void", tone: "neutral" },
	UNCOLLECTIBLE: { label: "Uncollectible", tone: "danger" },
} as const satisfies Record<InvoiceStatus, { label: string; tone: Tone }>;

const STATUS_ORDER = [
	"DRAFT",
	"OPEN",
	"PAID",
	"VOID",
	"UNCOLLECTIBLE",
] as const satisfies readonly InvoiceStatus[];

const DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
const COUNT = new Intl.NumberFormat("en-US");

const formatDate = (iso: string): string => DATE.format(new Date(iso));

const customerName = (id: string): string =>
	CUSTOMERS.find((customer) => customer.id === id)?.name ?? shortId(id);

/** Paid date for a paid invoice, due date for an unpaid one, null for a void one. */
const dueOrPaid = (invoice: Invoice): string | null => {
	if (invoice.status === "PAID") {
		return invoice.paidAt === null
			? null
			: `Paid ${formatDate(invoice.paidAt)}`;
	}
	if (invoice.status === "VOID") return null;
	return `Due ${formatDate(invoice.dueAt)}`;
};

// An uncollectible or void invoice will not be paid, so its header shows no due date.
const detailStamp = (invoice: Invoice): string | null => {
	if (invoice.status === "PAID" && invoice.paidAt !== null) {
		return `Paid ${formatDate(invoice.paidAt)}`;
	}
	if (invoice.status === "DRAFT" || invoice.status === "OPEN") {
		return `Due ${formatDate(invoice.dueAt)}`;
	}
	return null;
};

// A void or paid invoice has nothing left to collect: no due date, no amount due.
const collectible = (status: InvoiceStatus): boolean =>
	status !== "PAID" && status !== "VOID";

type TotalsRow = {
	label: string;
	value: string;
	emphasis: boolean;
	rule: boolean;
};

const invoiceTotalsRows = (invoice: Invoice): TotalsRow[] => {
	const amountPaid = invoice.status === "PAID" ? invoice.total.amount : 0;
	const amountDue = invoice.total.amount - amountPaid;
	const money = (amount: number): string =>
		formatMoney({ amount, currency: invoice.total.currency });
	const dueShown = collectible(invoice.status);
	const dueStressed = dueShown && amountDue > 0;
	const rows: TotalsRow[] = [
		{
			label: "Subtotal",
			value: formatMoney(invoice.subtotal),
			emphasis: false,
			rule: false,
		},
		{
			label: "VAT",
			value: formatMoney(invoice.tax),
			emphasis: false,
			rule: false,
		},
		{
			label: "Total",
			value: formatMoney(invoice.total),
			emphasis: !dueStressed,
			rule: true,
		},
	];
	if (amountPaid !== 0) {
		rows.push({
			label: "Amount paid",
			value: money(amountPaid),
			emphasis: false,
			rule: false,
		});
	}
	if (dueShown) {
		rows.push({
			label: "Amount due",
			value: money(amountDue),
			emphasis: dueStressed,
			rule: false,
		});
	}
	return rows;
};

const LIST_COLUMNS: readonly TableColumn[] = [
	{ label: "Number", mono: true },
	{ label: "Customer" },
	{ label: "Status" },
	{ label: "Amount", className: "text-right tabular-nums" },
	{ label: "Due / Paid", className: "hidden @min-[28rem]:table-cell" },
	{ label: "Created", className: "hidden @min-[36rem]:table-cell" },
];

const LINE_COLUMNS: readonly TableColumn[] = [
	{ label: "Description" },
	{
		label: "Quantity",
		className: "hidden text-right tabular-nums @min-[26rem]:table-cell",
	},
	{
		label: "Unit amount",
		className: "hidden text-right tabular-nums @min-[26rem]:table-cell",
	},
	{ label: "Amount", className: "text-right tabular-nums" },
];

function StatusBadge({ status }: { status: InvoiceStatus }) {
	const badge = STATUS_BADGES[status];
	return <Badge tone={badge.tone}>{badge.label}</Badge>;
}

export function InvoicesView({ navigate }: ViewProps) {
	const [openId, setOpenId] = useState<string | null>(null);
	const [status, setStatus] = useState<InvoiceStatus | "all">("all");
	const rootRef = useRef<HTMLDivElement>(null);
	const backRef = useRef<HTMLButtonElement>(null);
	const focusBack = useRef(false);
	const returnTo = useRef<string | null>(null);

	const open = INVOICES.find((invoice) => invoice.id === openId);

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
			?.querySelector<HTMLElement>(`[data-invoice-open="${id}"]`)
			?.closest("button")
			?.focus({ preventScroll: true });
	}, [open]);

	if (open !== undefined) {
		return (
			<InvoiceDetail
				invoice={open}
				navigate={navigate}
				backRef={backRef}
				onBack={() => {
					returnTo.current = open.id;
					setOpenId(null);
				}}
			/>
		);
	}

	const rows =
		status === "all"
			? INVOICES
			: INVOICES.filter((invoice) => invoice.status === status);
	const filterLabel = status === "all" ? null : STATUS_BADGES[status].label;

	return (
		<div ref={rootRef} className="flex size-full min-h-0 flex-col">
			<ViewHeader title="Invoices">
				<select
					aria-label="Filter by status"
					value={status}
					onChange={(event) => {
						const value = event.target.value;
						setStatus(STATUS_ORDER.find((option) => option === value) ?? "all");
					}}
					className={cn(
						"h-6 rounded-md border border-fd-border bg-fd-card px-1.5 text-[10.5px] text-fd-foreground",
						FOCUS,
					)}
				>
					<option value="all">All statuses</option>
					{STATUS_ORDER.map((option) => (
						<option key={option} value={option}>
							{STATUS_BADGES[option].label}
						</option>
					))}
				</select>
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-auto pb-3">
				{rows.length === 0 ? (
					<div className="mx-3 flex flex-col items-start gap-2 rounded-lg border border-fd-border p-4 text-[12px]">
						<p className="font-medium">No invoices match these filters</p>
						{filterLabel === null ? null : (
							<p className="text-[11px] text-fd-muted-foreground">
								Filtered by status {filterLabel}.
							</p>
						)}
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
					<div className="px-3">
						<DataTable
							caption="Invoices"
							columns={LIST_COLUMNS}
							rows={rows.map((invoice) => [
								<span key="number" data-invoice-open={invoice.id}>
									{invoice.number}
								</span>,
								customerName(invoice.customerId),
								<StatusBadge key="status" status={invoice.status} />,
								formatMoney(invoice.total),
								dueOrPaid(invoice) ?? <Muted key="due">—</Muted>,
								<Muted key="created">{formatDate(invoice.createdAt)}</Muted>,
							])}
							onOpen={(index) => {
								const invoice = rows[index];
								if (invoice === undefined) return;
								focusBack.current = true;
								setOpenId(invoice.id);
							}}
							openLabel={(index) => `Open invoice ${rows[index]?.number ?? ""}`}
						/>
					</div>
				)}
			</div>
		</div>
	);
}

function InvoiceDetail({
	invoice,
	navigate,
	backRef,
	onBack,
}: {
	invoice: Invoice;
	navigate: ViewProps["navigate"];
	backRef: RefObject<HTMLButtonElement | null>;
	onBack: () => void;
}) {
	const stamp = detailStamp(invoice);

	return (
		<div className="flex size-full min-h-0 flex-col">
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
					Invoices
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-[15px] font-semibold tabular-nums">
						{formatMoney(invoice.total)}
					</h3>
					<StatusBadge status={invoice.status} />
				</div>
				<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10.5px] text-fd-muted-foreground">
					<Mono>{invoice.number}</Mono>
					{stamp === null ? null : <span>{stamp}</span>}
					<span>Created {formatDate(invoice.createdAt)}</span>
					<IdChip id={invoice.id} />
				</div>
				<div className="mt-3">
					<RecordPanel invoice={invoice} navigate={navigate} />
				</div>
			</div>
		</div>
	);
}

function IdChip({ id }: { id: string }) {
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
				aria-label={`Copy invoice id ${id}`}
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

function RouteLink({
	children,
	onClick,
	mono = false,
	title,
}: {
	children: ReactNode;
	onClick: (() => void) | undefined;
	mono?: boolean;
	title?: string;
}) {
	if (onClick === undefined) {
		return (
			<span title={title} className={cn(mono && "font-mono text-[10.5px]")}>
				{children}
			</span>
		);
	}
	return (
		<button
			type="button"
			title={title}
			onClick={onClick}
			className={cn(
				"-mx-0.5 min-h-6 rounded px-0.5 text-left underline decoration-fd-border underline-offset-2 hover:decoration-fd-foreground",
				mono && "font-mono text-[10.5px]",
				FOCUS,
			)}
		>
			{children}
		</button>
	);
}

function RecordPanel({
	invoice,
	navigate,
}: {
	invoice: Invoice;
	navigate: ViewProps["navigate"];
}) {
	return (
		<div className="flex flex-col gap-3">
			<Card title="Details">
				<dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 px-3 pb-3 @min-[24rem]:grid-cols-2">
					<Field label="Status">
						<StatusBadge status={invoice.status} />
					</Field>
					<Field label="Customer">
						<RouteLink
							title={invoice.customerId}
							onClick={
								navigate === undefined ? undefined : () => navigate("customers")
							}
						>
							{customerName(invoice.customerId)}
						</RouteLink>
					</Field>
					<Field label="Subscription">
						{invoice.subscriptionId === null ? (
							<Muted>—</Muted>
						) : (
							<RouteLink
								mono
								title={invoice.subscriptionId}
								onClick={
									navigate === undefined
										? undefined
										: () => navigate("subscriptions")
								}
							>
								{shortId(invoice.subscriptionId)}
							</RouteLink>
						)}
					</Field>
					<Field label="Due date">
						{collectible(invoice.status) ? (
							formatDate(invoice.dueAt)
						) : (
							<Muted>—</Muted>
						)}
					</Field>
					<Field label="Created">{formatDate(invoice.createdAt)}</Field>
					{invoice.paidAt === null ? null : (
						<Field label="Paid">{formatDate(invoice.paidAt)}</Field>
					)}
				</dl>
			</Card>
			<Card title="Lines">
				<div className="px-3">
					<DataTable
						caption="Invoice lines"
						columns={LINE_COLUMNS}
						rows={invoice.lines.map((line) => [
							<span key="description" className="flex flex-col">
								{line.description}
								<span className="font-mono text-[10px] text-fd-muted-foreground @min-[26rem]:hidden">
									{COUNT.format(line.quantity)} × {formatMoney(line.unitAmount)}
								</span>
							</span>,
							COUNT.format(line.quantity),
							formatMoney(line.unitAmount),
							formatMoney({
								amount: line.quantity * line.unitAmount.amount,
								currency: line.unitAmount.currency,
							}),
						])}
					/>
				</div>
				<dl className="ml-auto grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 px-3 pt-2.5 pb-3 text-[11px] tabular-nums">
					{invoiceTotalsRows(invoice).map((row) => (
						<Fragment key={row.label}>
							<dt
								className={cn(
									row.rule && "border-t border-fd-border pt-1.5",
									row.emphasis && "font-semibold",
								)}
							>
								{row.label}
							</dt>
							<dd
								className={cn(
									"text-right",
									row.rule && "border-t border-fd-border pt-1.5",
									row.emphasis && "font-semibold",
								)}
							>
								{row.value}
							</dd>
						</Fragment>
					))}
				</dl>
			</Card>
		</div>
	);
}
