"use client";

import { useMemo, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";

import { CUSTOMERS, SUBSCRIPTIONS } from "../fixture";
import type { SubscriptionStatus, Tone, ViewProps } from "../types";
import {
	Badge,
	Button,
	DataTable,
	formatMoney,
	Icon,
	Muted,
	ViewHeader,
} from "../ui";
import type { TableColumn } from "../ui";

/** Every status the real filter offers, in its order, including ones the sample data never reaches. */
const STATUSES = [
	"INCOMPLETE",
	"INCOMPLETE_EXPIRED",
	"TRIALING",
	"ACTIVE",
	"PAST_DUE",
	"CANCELED",
	"UNPAID",
	"PAUSED",
] as const;

type FilterStatus = (typeof STATUSES)[number];

const STATUS_LABELS = {
	INCOMPLETE: "Incomplete",
	INCOMPLETE_EXPIRED: "Incomplete expired",
	TRIALING: "Trialing",
	ACTIVE: "Active",
	PAST_DUE: "Past due",
	CANCELED: "Canceled",
	UNPAID: "Unpaid",
	PAUSED: "Paused",
} as const satisfies Record<FilterStatus, string>;

const STATUS_TONES = {
	ACTIVE: "success",
	TRIALING: "success",
	PAST_DUE: "warning",
	CANCELED: "neutral",
} as const satisfies Record<SubscriptionStatus, Tone>;

const FIELD =
	"h-6 appearance-none rounded-md border border-fd-border bg-fd-card pr-6 pl-2 text-[10.5px] text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const LINK =
	"inline-flex min-h-6 items-center rounded-sm text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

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

const COLUMNS: readonly TableColumn[] = [
	{ label: "Customer" },
	{ label: "Status" },
	{ label: "Product", className: "hidden @min-[28rem]:table-cell" },
	{ label: "Amount", className: "hidden @min-[36rem]:table-cell" },
	{ label: "Period end", className: "hidden @min-[44rem]:table-cell" },
];

const customerName = (id: string): string =>
	CUSTOMERS.find((customer) => customer.id === id)?.name ?? id;

function Select({
	label,
	value,
	onChange,
	children,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	children: ReactNode;
}) {
	return (
		<span className="relative inline-flex min-w-0">
			<select
				value={value}
				onChange={(event) => onChange(event.target.value)}
				aria-label={label}
				className={cn(FIELD, "max-w-40 min-w-0 truncate")}
			>
				{children}
			</select>
			<Icon
				name="chevron"
				className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-fd-muted-foreground"
			/>
		</span>
	);
}

export function SubscriptionsView({ navigate }: ViewProps) {
	const [status, setStatus] = useState<FilterStatus | "">("");
	const [customer, setCustomer] = useState("");

	const rows = useMemo(
		() =>
			SUBSCRIPTIONS.filter(
				(subscription) =>
					(status === "" || subscription.status === status) &&
					(customer === "" || subscription.customerId === customer),
			),
		[status, customer],
	);

	const filters = [
		status === "" ? null : `status ${STATUS_LABELS[status]}`,
		customer === "" ? null : `customer ${customerName(customer)}`,
	].filter((part): part is string => part !== null);

	const clearFilters = () => {
		setStatus("");
		setCustomer("");
	};

	return (
		<div className="flex size-full min-h-0 flex-col">
			<ViewHeader title="Subscriptions" />

			<div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2">
				<Select
					label="Filter by status"
					value={status}
					onChange={(value) =>
						setStatus(STATUSES.find((option) => option === value) ?? "")
					}
				>
					<option value="">All statuses</option>
					{STATUSES.map((value) => (
						<option key={value} value={value}>
							{STATUS_LABELS[value]}
						</option>
					))}
				</Select>
				<Select
					label="Filter by customer"
					value={customer}
					onChange={setCustomer}
				>
					<option value="">All customers</option>
					{CUSTOMERS.map((option) => (
						<option key={option.id} value={option.id}>
							{option.name}
						</option>
					))}
				</Select>
			</div>

			<div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
				{rows.length === 0 ? (
					<div className="flex flex-col items-center gap-1.5 rounded-lg border border-fd-border px-4 py-10 text-center">
						<p className="text-[12px] font-medium">
							{filters.length === 0
								? "No subscriptions yet"
								: "No subscriptions match these filters"}
						</p>
						<p className="text-[11px] text-fd-muted-foreground">
							{filters.length === 0
								? "Subscriptions appear here as soon as the app or the API creates them."
								: `Filtered by ${filters.join(" and ")}.`}
						</p>
						{filters.length === 0 ? null : (
							<Button size="sm" onClick={clearFilters} className="mt-1">
								Clear filters
							</Button>
						)}
					</div>
				) : (
					<DataTable
						caption="Subscriptions"
						columns={COLUMNS}
						rows={rows.map((subscription) => [
							navigate === undefined ? (
								<span key="customer" className="font-medium">
									{customerName(subscription.customerId)}
								</span>
							) : (
								<button
									key="customer"
									type="button"
									onClick={() => navigate("customers")}
									className={cn(LINK, "font-medium")}
								>
									{customerName(subscription.customerId)}
								</button>
							),
							<Badge key="status" tone={STATUS_TONES[subscription.status]}>
								{STATUS_LABELS[subscription.status]}
							</Badge>,
							subscription.plan,
							`${formatMoney(subscription.price)} / ${subscription.interval}`,
							<Muted key="end">
								{subscription.status === "CANCELED"
									? `Ended ${formatListDate(subscription.canceledAt ?? subscription.currentPeriodEnd)}`
									: `Renews ${formatListDate(subscription.currentPeriodEnd)}`}
							</Muted>,
						])}
					/>
				)}
			</div>
		</div>
	);
}
