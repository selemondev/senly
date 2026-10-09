"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { CUSTOMERS, INVOICES, physicalId, SUBSCRIPTIONS } from "../fixture";
import type {
	Customer,
	InvoiceStatus,
	RouteId,
	Subscription,
	SubscriptionStatus,
	Tone,
	ViewProps,
} from "../types";
import {
	Badge,
	Button,
	DataTable,
	formatMoney,
	formatTime,
	Icon,
	Mono,
	Muted,
	shortId,
	ViewHeader,
} from "../ui";
import type { TableColumn } from "../ui";
import { TablesView } from "./tables";

const SUBSCRIPTION_STATUSES: Record<
	SubscriptionStatus,
	{ label: string; tone: Tone }
> = {
	ACTIVE: { label: "Active", tone: "success" },
	TRIALING: { label: "Trialing", tone: "success" },
	PAST_DUE: { label: "Past due", tone: "warning" },
	CANCELED: { label: "Canceled", tone: "neutral" },
};

const INVOICE_STATUSES: Record<InvoiceStatus, { label: string; tone: Tone }> = {
	DRAFT: { label: "Draft", tone: "neutral" },
	OPEN: { label: "Open", tone: "neutral" },
	PAID: { label: "Paid", tone: "success" },
	VOID: { label: "Void", tone: "neutral" },
	UNCOLLECTIBLE: { label: "Uncollectible", tone: "danger" },
};

const SAMPLE_YEAR = 2026;

const DAY = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	timeZone: "UTC",
});

const DAY_WITH_YEAR = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

/** Like real Studio's list dates, the year shows only outside the current one; the sample's year is fixed. */
const formatListDate = (iso: string): string => {
	const at = new Date(iso);
	return at.getUTCFullYear() === SAMPLE_YEAR
		? DAY.format(at)
		: DAY_WITH_YEAR.format(at);
};

const LINK =
	"inline-flex min-h-6 items-center rounded-sm text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const LIST_COLUMNS: readonly TableColumn[] = [
	{ label: "Name" },
	{ label: "Email", className: "hidden @min-[36rem]:table-cell" },
	{ label: "Subscription" },
	{ label: "Total paid", className: "hidden @min-[30rem]:table-cell" },
	{ label: "Phone", className: "hidden @min-[52rem]:table-cell", mono: true },
	{ label: "Created", className: "hidden @min-[44rem]:table-cell" },
];

const SUBSCRIPTION_COLUMNS: readonly TableColumn[] = [
	{ label: "Subscription", mono: true },
	{ label: "Status" },
	{ label: "Period end", className: "hidden @min-[24rem]:table-cell" },
];

const INVOICE_COLUMNS: readonly TableColumn[] = [
	{ label: "Number", mono: true },
	{ label: "Status" },
	{ label: "Amount", className: "hidden @min-[24rem]:table-cell" },
	{ label: "Due", className: "hidden @min-[32rem]:table-cell" },
	{ label: "Created", className: "hidden @min-[40rem]:table-cell" },
];

/** The list shows the subscription that still bills, falling back to an ended one. */
const listedSubscription = (customer: Customer): Subscription | undefined => {
	const own = SUBSCRIPTIONS.filter(
		(subscription) => subscription.customerId === customer.id,
	);
	return (
		own.find((subscription) => subscription.status !== "CANCELED") ?? own[0]
	);
};

function CrossLink({
	to,
	navigate,
	title,
	children,
}: {
	to: RouteId;
	navigate: ViewProps["navigate"];
	title?: string;
	children: ReactNode;
}) {
	if (navigate === undefined) return <span title={title}>{children}</span>;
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

function Empty({ children }: { children: ReactNode }) {
	return (
		<p className="rounded-lg border border-fd-border px-3 py-3 text-[11px] text-fd-muted-foreground">
			{children}
		</p>
	);
}

function MoreActions({
	triggerRef,
	onOpenDatabase,
}: {
	triggerRef: RefObject<HTMLButtonElement | null>;
	onOpenDatabase: () => void;
}) {
	const [open, setOpen] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);
	const menuId = useId();

	useEffect(() => {
		if (!open) return;
		menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			if (
				!menuRef.current?.contains(target) &&
				!triggerRef.current?.contains(target)
			)
				setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, triggerRef]);

	const close = () => {
		setOpen(false);
		triggerRef.current?.focus();
	};

	return (
		<div className="relative shrink-0">
			<button
				ref={triggerRef}
				type="button"
				aria-label="More actions"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				onClick={() => setOpen((value) => !value)}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown") {
						event.preventDefault();
						setOpen(true);
					}
				}}
				className="grid size-6 place-items-center rounded-md border border-fd-border bg-fd-card text-fd-muted-foreground hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 16 16"
					className="size-3"
					fill="currentColor"
				>
					<circle cx="3.5" cy="8" r="1.25" />
					<circle cx="8" cy="8" r="1.25" />
					<circle cx="12.5" cy="8" r="1.25" />
				</svg>
			</button>
			{open ? (
				<div
					ref={menuRef}
					id={menuId}
					role="menu"
					aria-label="More actions"
					tabIndex={-1}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							close();
						} else if (event.key === "Tab") {
							setOpen(false);
						} else if (
							event.key === "ArrowDown" ||
							event.key === "ArrowUp" ||
							event.key === "Home" ||
							event.key === "End"
						) {
							event.preventDefault();
							menuRef.current
								?.querySelector<HTMLElement>('[role="menuitem"]')
								?.focus();
						}
					}}
					className="absolute top-full right-0 z-30 mt-1 flex min-w-40 flex-col rounded-md border border-fd-border bg-fd-card p-1 shadow-md"
				>
					<button
						type="button"
						role="menuitem"
						tabIndex={-1}
						onClick={() => {
							setOpen(false);
							onOpenDatabase();
						}}
						className="flex h-7 items-center gap-2 rounded px-2 text-left text-[11px] hover:bg-fd-muted focus-visible:bg-fd-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
					>
						<Icon name="grid" className="text-fd-muted-foreground" />
						Open in database
					</button>
				</div>
			) : null}
		</div>
	);
}

type DetailFocus = "heading" | "menu" | null;

function CustomerDetail({
	customer,
	focusOnMount,
	onBack,
	onOpenDatabase,
	navigate,
}: {
	customer: Customer;
	focusOnMount: DetailFocus;
	onBack: () => void;
	onOpenDatabase: () => void;
	navigate: ViewProps["navigate"];
}) {
	const heading = useRef<HTMLHeadingElement>(null);
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const subscriptions = SUBSCRIPTIONS.filter(
		(subscription) => subscription.customerId === customer.id,
	);
	const invoices = INVOICES.filter(
		(invoice) => invoice.customerId === customer.id,
	);

	// Only on mount: a preset record must not pull focus (or the page) to the demo.
	// biome-ignore lint/correctness/useExhaustiveDependencies: focus once per mount
	useEffect(() => {
		if (focusOnMount === "heading") heading.current?.focus();
		if (focusOnMount === "menu") menuTrigger.current?.focus();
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
					Customers
				</Button>
				<div className="flex min-w-0 items-center gap-2">
					<h3
						ref={heading}
						tabIndex={-1}
						className="min-w-0 flex-1 truncate text-[15px] font-semibold outline-none"
					>
						{customer.name}
					</h3>
					<MoreActions
						triggerRef={menuTrigger}
						onOpenDatabase={onOpenDatabase}
					/>
				</div>
				<span className="text-[10.5px]">
					<Muted>Created {formatTime(customer.createdAt)}</Muted>
				</span>
				<CopyId id={customer.id} label="Copy customer id" />
			</div>

			<Card title="Details">
				<dl className="grid gap-x-6 gap-y-2 rounded-lg border border-fd-border px-3 py-2.5 text-[11px] @min-[30rem]:grid-cols-2">
					<div className="flex min-w-0 flex-col gap-0.5">
						<dt className="text-[10px] text-fd-muted-foreground">Email</dt>
						<dd className="truncate">{customer.email}</dd>
					</div>
					<div className="flex min-w-0 flex-col gap-0.5">
						<dt className="text-[10px] text-fd-muted-foreground">Phone</dt>
						<dd className="truncate font-mono" translate="no">
							{customer.phone}
						</dd>
					</div>
				</dl>
			</Card>

			<Card title="Subscriptions">
				{subscriptions.length === 0 ? (
					<Empty>No subscriptions for this customer yet.</Empty>
				) : (
					<DataTable
						caption={`Subscriptions of ${customer.name}`}
						columns={SUBSCRIPTION_COLUMNS}
						rows={subscriptions.map((subscription) => {
							const status = SUBSCRIPTION_STATUSES[subscription.status];
							return [
								<CrossLink
									key="id"
									to="subscriptions"
									navigate={navigate}
									title={subscription.id}
								>
									{shortId(subscription.id)}
								</CrossLink>,
								<Badge key="status" tone={status.tone}>
									{status.label}
								</Badge>,
								<Muted key="end">
									{subscription.status === "CANCELED"
										? `Ended ${formatListDate(subscription.canceledAt ?? subscription.currentPeriodEnd)}`
										: `Renews ${formatListDate(subscription.currentPeriodEnd)}`}
								</Muted>,
							];
						})}
					/>
				)}
			</Card>

			<Card title="Invoices">
				{invoices.length === 0 ? (
					<Empty>No invoices for this customer yet.</Empty>
				) : (
					<DataTable
						caption={`Invoices of ${customer.name}`}
						columns={INVOICE_COLUMNS}
						rows={invoices.map((invoice) => {
							const status = INVOICE_STATUSES[invoice.status];
							const due =
								invoice.status === "DRAFT" || invoice.status === "OPEN";
							return [
								<CrossLink
									key="number"
									to="invoices"
									navigate={navigate}
									title={invoice.id}
								>
									{invoice.number}
								</CrossLink>,
								<Badge key="status" tone={status.tone}>
									{status.label}
								</Badge>,
								formatMoney(invoice.total),
								<Muted key="due">
									{due ? `Due ${formatListDate(invoice.dueAt)}` : "—"}
								</Muted>,
								<Muted key="created">{formatTime(invoice.createdAt)}</Muted>,
							];
						})}
					/>
				)}
			</Card>
		</div>
	);
}

export function CustomersView({
	navigate,
	initialCustomerId,
}: ViewProps & { initialCustomerId?: string }) {
	const [term, setTerm] = useState("");
	const [openId, setOpenId] = useState<string | null>(
		initialCustomerId ?? null,
	);
	const [inDatabase, setInDatabase] = useState(false);
	const [detailFocus, setDetailFocus] = useState<DetailFocus>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const backToCustomer = useRef<HTMLButtonElement>(null);
	const returnTo = useRef<string | null>(null);

	const needle = term.trim().toLowerCase();
	const rows = useMemo(
		() =>
			needle === ""
				? CUSTOMERS
				: CUSTOMERS.filter((customer) =>
						[customer.name, customer.email, customer.phone].some((field) =>
							field.toLowerCase().includes(needle),
						),
					),
		[needle],
	);

	const open =
		openId === null
			? undefined
			: CUSTOMERS.find((customer) => customer.id === openId);

	// Back from a record returns focus to the row's open button, as the list is rebuilt on return.
	useEffect(() => {
		if (openId !== null || returnTo.current === null) return;
		const index = rows.findIndex(
			(customer) => customer.id === returnTo.current,
		);
		returnTo.current = null;
		if (index === -1) return;
		listRef.current
			?.querySelector<HTMLButtonElement>(
				`tbody tr:nth-child(${index + 1}) button`,
			)
			?.focus();
	}, [openId, rows]);

	useEffect(() => {
		if (inDatabase) backToCustomer.current?.focus();
	}, [inDatabase]);

	if (open !== undefined && inDatabase) {
		return (
			<div className="flex size-full min-h-0 flex-col">
				<div className="flex shrink-0 items-center gap-2 border-b border-fd-border px-3 py-1.5">
					<Button
						ref={backToCustomer}
						variant="ghost"
						size="sm"
						onClick={() => {
							setDetailFocus("menu");
							setInDatabase(false);
						}}
					>
						<Icon name="chevron" className="rotate-90" />
						Back to customer
					</Button>
					<span className="min-w-0 truncate text-[10.5px]">
						<Muted>{open.name}</Muted>
					</span>
				</div>
				<div className="min-h-0 flex-1">
					<TablesView
						navigate={navigate}
						initialTable="customers"
						initialFilter={{ column: "id", value: physicalId(open.id) }}
					/>
				</div>
			</div>
		);
	}

	if (open !== undefined) {
		return (
			<div className="flex size-full min-h-0 flex-col">
				<CustomerDetail
					customer={open}
					focusOnMount={detailFocus}
					navigate={navigate}
					onOpenDatabase={() => setInDatabase(true)}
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
			<ViewHeader title="Customers">
				<span className="relative flex min-w-0 items-center">
					<Icon
						name="search"
						className="pointer-events-none absolute left-2 text-fd-muted-foreground"
					/>
					<input
						type="search"
						value={term}
						onChange={(event) => setTerm(event.target.value)}
						placeholder="Search customers"
						aria-label="Search customers by name, email or phone"
						autoComplete="off"
						spellCheck={false}
						className="h-6 w-36 min-w-0 rounded-md border border-fd-border bg-fd-card pr-2 pl-6 text-[10.5px] text-fd-foreground placeholder:text-fd-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand @min-[30rem]:w-52"
					/>
				</span>
			</ViewHeader>

			<div ref={listRef} className="min-h-0 flex-1 overflow-auto px-3 pb-3">
				{rows.length === 0 ? (
					<div className="flex flex-col items-center gap-1.5 rounded-lg border border-fd-border px-4 py-10 text-center">
						<p className="text-[12px] font-medium">
							No customers match “{term.trim()}”
						</p>
						<p className="text-[11px] text-fd-muted-foreground">
							Filtered by name, email or phone “{term.trim()}”.
						</p>
						<Button size="sm" onClick={() => setTerm("")} className="mt-1">
							Clear filters
						</Button>
					</div>
				) : (
					<DataTable
						caption="Customers"
						columns={LIST_COLUMNS}
						onOpen={(index) => {
							const customer = rows[index];
							if (customer === undefined) return;
							setDetailFocus("heading");
							setOpenId(customer.id);
						}}
						openLabel={(index) => `Open ${rows[index]?.name ?? "customer"}`}
						rows={rows.map((customer) => {
							const subscription = listedSubscription(customer);
							const paid = INVOICES.reduce(
								(sum, invoice) =>
									invoice.customerId === customer.id &&
									invoice.status === "PAID"
										? sum + invoice.total.amount
										: sum,
								0,
							);
							const status =
								subscription === undefined
									? undefined
									: SUBSCRIPTION_STATUSES[subscription.status];
							return [
								<span key="name" className="font-medium">
									{customer.name}
								</span>,
								<Muted key="email">{customer.email}</Muted>,
								subscription === undefined || status === undefined ? (
									<Muted key="subscription">—</Muted>
								) : (
									<span
										key="subscription"
										className="flex min-w-0 items-center gap-1.5"
									>
										<Badge tone={status.tone}>{status.label}</Badge>
										<span className="hidden truncate text-fd-muted-foreground @min-[40rem]:inline">
											{subscription.plan}
										</span>
									</span>
								),
								paid === 0 ? (
									<Muted key="paid">—</Muted>
								) : (
									formatMoney({ amount: paid, currency: "KES" })
								),
								<span key="phone" translate="no">
									{customer.phone}
								</span>,
								<Muted key="created">{formatTime(customer.createdAt)}</Muted>,
							];
						})}
					/>
				)}
			</div>
		</div>
	);
}
