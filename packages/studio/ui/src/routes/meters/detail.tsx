import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import {
	FieldControl,
	FieldError,
	FieldLabel,
	Field as FormField,
} from "@senly/ui/field";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode } from "react";

import type {
	MeterDetail,
	PriceListRow,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { JsonCode } from "../../components/json-code";
import { TimeCell } from "../../components/time-cell";
import { formatDateTime, statusTone } from "../../lib/domain-format";
import { useMeter, useMeterUsage } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { priceStatus } from "../prices/detail";
import { formatPriceAmount, PRICING_MODEL_LABELS } from "../products/detail";
import { formatProperties, UsageEventCustomer } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";
import {
	currentMonthUtc,
	initialMetersSearch,
	usageFiguresView,
	usagePeriodQuery,
} from "./search";
import { MeterActiveDialog, MeterRenameSheet } from "./write";
import { aggregationLabel } from "./write-form";

const route = getRouteApi("/meters/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const COUNT = new Intl.NumberFormat();

/** Active or Inactive, always as a word. */
export const MeterStatusBadge = ({
	active,
}: {
	active: boolean;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={active ? "positive" : "neutral"}
	>
		{active ? "Active" : "Inactive"}
	</Badge>
);

/** A labelled value in a card. */
const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span className="domain-field__value">{children}</span>
	</div>
);

const MeterFields = ({ detail }: { detail: MeterDetail }): ReactElement => {
	const { meter, filter, updatedAt } = detail;
	return (
		<div className="domain-fields">
			<Field label="Slug">
				<span className="domain-field__value--mono" translate="no">
					{meter.slug}
				</span>
			</Field>
			<Field label="Event name">
				<span className="domain-field__value--mono" translate="no">
					{meter.eventName}
				</span>
			</Field>
			<Field label="Aggregation">{aggregationLabel(meter.aggregation)}</Field>
			<Field label="Property">
				{meter.aggregationProperty === null ? (
					"—"
				) : (
					<span className="domain-field__value--mono" translate="no">
						{meter.aggregationProperty}
					</span>
				)}
			</Field>
			<Field label="Filter">
				{filter === null || filter === undefined ? (
					"—"
				) : (
					<pre className="domain-metadata__json">
						<JsonCode value={JSON.stringify(filter, null, 2)} />
					</pre>
				)}
			</Field>
			<Field label="Status">
				<MeterStatusBadge active={meter.active} />
			</Field>
			<Field label="Created">
				<span title={meter.createdAt}>{formatDateTime(meter.createdAt)}</span>
			</Field>
			<Field label="Updated">
				{updatedAt === null ? (
					"—"
				) : (
					<span title={updatedAt}>{formatDateTime(updatedAt)}</span>
				)}
			</Field>
		</div>
	);
};

/**
 * One customer's usage over whole UTC days. The SDK computes it per call, so
 * nothing is read until a customer is picked.
 */
const MeterUsageCard = ({ meterId }: { meterId: string }): ReactElement => {
	const client = useDomainClient();
	const [customerId, setCustomerId] = useState<string | null>(null);
	const [period, setPeriod] = useState(() => currentMonthUtc(new Date()));
	const verdict = usagePeriodQuery(customerId, period.from, period.to);
	const usage = useMeterUsage(
		client,
		meterId,
		verdict.state === "ready" ? verdict.query : null,
	);
	const errors: { from?: string; to?: string } =
		verdict.state === "invalid" ? verdict : {};
	const view = usageFiguresView(customerId, verdict, usage.data);
	const shown = view.state === "shown" ? view.usage : undefined;
	const figure = (value: number | undefined): ReactNode =>
		value === undefined ? (
			<Skeleton className="domain-line domain-line--id" />
		) : (
			COUNT.format(value)
		);

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Usage for a customer</h2>
			<div className="usage-period">
				<FormField name="usage-customer">
					<FieldLabel>Customer</FieldLabel>
					<CustomerSelect
						name="usage-customer"
						label="Customer"
						placeholder="Search by name, email or phone"
						className="usage-period__customer"
						value={customerId}
						invalid={false}
						disabled={false}
						onValueChange={setCustomerId}
					/>
				</FormField>
				<FormField name="usage-from" invalid={errors.from !== undefined}>
					<FieldLabel>From (UTC)</FieldLabel>
					<FieldControl
						type="date"
						value={period.from}
						onChange={(event: ChangeEvent<HTMLInputElement>) => {
							const from = event.target.value;
							setPeriod((current) => ({ ...current, from }));
						}}
					/>
					<FieldError match={errors.from !== undefined}>
						{errors.from}
					</FieldError>
				</FormField>
				<FormField name="usage-to" invalid={errors.to !== undefined}>
					<FieldLabel>To (UTC)</FieldLabel>
					<FieldControl
						type="date"
						value={period.to}
						onChange={(event: ChangeEvent<HTMLInputElement>) => {
							const to = event.target.value;
							setPeriod((current) => ({ ...current, to }));
						}}
					/>
					<FieldError match={errors.to !== undefined}>{errors.to}</FieldError>
				</FormField>
			</div>
			{view.state === "pick-customer" ? (
				<p className="domain-panel__empty">
					Pick a customer to see their usage for this period.
				</p>
			) : usage.error !== null ? (
				<DomainErrorPanel
					error={usage.error}
					onRetry={() => {
						void usage.refetch();
					}}
				/>
			) : view.state === "fix-period" ? (
				<p className="domain-panel__empty">
					Fix the dates above to see this customer's usage.
				</p>
			) : (
				<div className="domain-fields" aria-busy={usage.isFetching}>
					<Field label="Measured">{figure(shown?.measured)}</Field>
					<Field label="Credited">{figure(shown?.credited)}</Field>
					<Field label="Billable">{figure(shown?.billable)}</Field>
				</div>
			)}
		</Card>
	);
};

const PricesCard = ({ prices }: { prices: PriceListRow[] }): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Prices on this meter
			<Badge variant="secondary">{prices.length}</Badge>
		</h2>
		{prices.length === 0 ? (
			<p className="domain-panel__empty">No price bills on this meter yet.</p>
		) : (
			<Table className="domain-related-table" density="compact">
				<TableHeader>
					<TableRow>
						<TableHead>Price</TableHead>
						<TableHead>Product</TableHead>
						<TableHead>Model</TableHead>
						<TableHead>Status</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{prices.map((price) => {
						const status = priceStatus(price);
						return (
							<TableRow key={price.id}>
								<TableCell>
									<Link
										to="/prices/$id"
										params={{ id: price.id }}
										className="domain-row-link"
										title={`Open ${price.id}`}
									>
										{formatPriceAmount(price)}
									</Link>
								</TableCell>
								<TableCell>
									{price.productName === null ? (
										// The product was soft-deleted; its page is gone.
										<span className="domain-cell--muted">Deleted product</span>
									) : (
										<Link
											to="/products/$id"
											params={{ id: price.productId }}
											className="domain-row-link"
											title={price.productName}
										>
											<span className="domain-cell__clip">
												{price.productName}
											</span>
										</Link>
									)}
								</TableCell>
								<TableCell>{PRICING_MODEL_LABELS[price.model]}</TableCell>
								<TableCell>
									<Badge
										variant="secondary"
										className="domain-status"
										data-tone={statusTone(status)}
									>
										{status}
									</Badge>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		)}
	</Card>
);

const RecentEventsCard = ({
	eventName,
	events,
}: {
	eventName: string;
	events: UsageEventSummary[];
}): ReactElement => (
	<Card className="domain-card">
		<div className="domain-card__head">
			<h2 className="domain-card__title">Recent events</h2>
			<Link
				to="/usage-events"
				search={{ ...initialUsageEventsSearch, event_name: eventName }}
				className="domain-field__link"
				aria-label={`View all ${eventName} events`}
			>
				View all
			</Link>
		</div>
		{events.length === 0 ? (
			<p className="domain-panel__empty">No usage events for this meter yet.</p>
		) : (
			// Event name is left out: every row carries this meter's.
			<Table className="domain-related-table" density="compact">
				<TableHeader>
					<TableRow>
						<TableHead>Customer</TableHead>
						<TableHead>External ID</TableHead>
						<TableHead>Properties</TableHead>
						<TableHead>Timestamp</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{events.map((event) => {
						const properties = formatProperties(event.properties);
						return (
							<TableRow key={event.id}>
								<TableCell>
									<UsageEventCustomer event={event} />
								</TableCell>
								<TableCell>
									<span translate="no">{event.externalCustomerId}</span>
								</TableCell>
								<TableCell>
									<span
										className="domain-cell__clip"
										translate="no"
										title={properties}
									>
										{properties}
									</span>
								</TableCell>
								<TableCell className="domain-rows__created">
									<TimeCell iso={event.timestamp} />
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		)}
	</Card>
);

export const MeterDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useMeter(client, id);
	const backToList = useBackToList();
	const [renaming, setRenaming] = useState(false);
	const [toggling, setToggling] = useState(false);
	// Retire and Reactivate swap the button that opened them; focus lands here
	// rather than falling to the document.
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const active = loaded?.meter.active;
	// Retire and Reactivate have no key: each changes which events the SDK accepts.
	const actions = useMemo<StudioAction[]>(() => {
		if (active === undefined) return [];
		return [
			{
				id: "meter.rename",
				label: "Rename meter",
				group: "This page",
				hotkey: EDIT_HOTKEY,
				keywords: ["edit", "name"],
				run: () => setRenaming(true),
			},
			active
				? {
						id: "meter.retire",
						label: "Retire meter…",
						group: "This page",
						keywords: ["deactivate", "disable", "archive"],
						run: () => setToggling(true),
					}
				: {
						id: "meter.reactivate",
						label: "Reactivate meter…",
						group: "This page",
						keywords: ["activate", "enable", "restore"],
						run: () => setToggling(true),
					},
		];
	}, [active]);
	useRegisterActions(actions);

	const back = (
		<Link
			to="/meters"
			search={initialMetersSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Meters
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<div className="domain-detail__heading">
					<Skeleton className="domain-line domain-line--title" />
					<Skeleton className="domain-line domain-line--id" />
				</div>
				<Skeleton className="domain-detail__skeleton" />
			</div>
		);
	}

	const { meter, prices, recentEvents } = detail.data;
	const writeLabel = (action: string): string =>
		handshake.readOnly
			? `${action} — unavailable, this connector is read-only`
			: action;
	const toggleLabel = meter.active ? "Retire" : "Reactivate";

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 ref={heading} className="domain-detail__title" tabIndex={-1}>
						{meter.name}
					</h1>
					<div className="domain-detail__actions">
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly}
							focusableWhenDisabled
							aria-label={writeLabel("Rename")}
							onClick={() => setRenaming(true)}
						>
							<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
							Rename
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly}
							focusableWhenDisabled
							aria-label={writeLabel(toggleLabel)}
							onClick={() => setToggling(true)}
						>
							{toggleLabel}
						</Button>
					</div>
				</div>
				<div className="domain-detail__meta">
					<IdChip id={meter.id} label="Copy meter id" />
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Meter</h2>
				<MeterFields detail={detail.data} />
			</Card>

			<MeterUsageCard meterId={meter.id} />
			<PricesCard prices={prices} />
			<RecentEventsCard eventName={meter.eventName} events={recentEvents} />

			<MeterRenameSheet
				meter={meter}
				landing={heading}
				open={renaming}
				onOpenChange={setRenaming}
			/>
			<MeterActiveDialog
				meter={meter}
				landing={heading}
				open={toggling}
				onOpenChange={setToggling}
			/>
		</div>
	);
};
