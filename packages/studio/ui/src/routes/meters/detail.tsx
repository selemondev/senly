import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import {
	FieldControl,
	FieldError,
	FieldLabel,
	Field as FormField,
} from "@senly/ui/field";
import { Skeleton } from "@senly/ui/skeleton";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	MeterDetail,
	PriceListRow,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCode } from "../../components/json-code";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { statusTone } from "../../lib/domain-format";
import { useMeter, useMeterUsage } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { priceStatus } from "../prices/detail";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
} from "../products/detail";
import { formatProperties } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";
import { meterAggregation } from "./list";
import {
	currentMonthUtc,
	initialMetersSearch,
	usageFiguresView,
	usagePeriodQuery,
} from "./search";
import { MeterActiveDialog, MeterRenameSheet } from "./write";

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

const MeterFields = ({ detail }: { detail: MeterDetail }): ReactElement => {
	const { meter, filter, updatedAt } = detail;
	const aggregation = meterAggregation(meter);
	return (
		<FieldGrid>
			<Field label="Slug" value={meter.slug} mono />
			<Field label="Event name" value={meter.eventName} mono />
			<Field
				label="Aggregation"
				value={
					aggregation.property === null ? (
						aggregation.label
					) : (
						<>
							{aggregation.label}{" "}
							<span className="domain-field__value--mono" translate="no">
								{aggregation.property}
							</span>
						</>
					)
				}
			/>
			<Field
				label="Filter"
				hideWhenNull
				value={
					filter === null || filter === undefined ? null : (
						<pre className="domain-metadata__json">
							<JsonCode value={JSON.stringify(filter, null, 2)} />
						</pre>
					)
				}
			/>
			<Field label="Updated" value={timeValue(updatedAt)} />
		</FieldGrid>
	);
};

/**
 * One customer's usage over whole UTC days. The SDK computes it per call, so
 * nothing is read until a customer is picked.
 */
const MeterUsageCard = ({ meterId }: { meterId: string }): ReactElement => {
	const client = useDomainClient();
	const [picked, setPicked] = useState<{
		id: string;
		label: string | null;
	} | null>(null);
	// The box's text as the combobox last reported it; null until it changes after a pick.
	const [boxText, setBoxText] = useState<string | null>(null);
	// Figures under a box that names someone else would be read as theirs.
	const named =
		picked !== null && (boxText === null || boxText === picked.label)
			? picked.id
			: null;
	const [period, setPeriod] = useState(() => currentMonthUtc(new Date()));
	const verdict = usagePeriodQuery(named, period.from, period.to);
	const usage = useMeterUsage(
		client,
		meterId,
		verdict.state === "ready" ? verdict.query : null,
	);
	const errors: { from?: string; to?: string } =
		verdict.state === "invalid" ? verdict : {};
	const view = usageFiguresView(named, verdict, usage.data);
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
						value={picked?.id ?? null}
						invalid={false}
						disabled={false}
						onValueChange={(id, label) => {
							setPicked(id === null ? null : { id, label });
							setBoxText(null);
						}}
						onInputValueChange={setBoxText}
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
					<Field label="Measured" value={figure(shown?.measured)} />
					<Field label="Credited" value={figure(shown?.credited)} />
					<Field label="Billable" value={figure(shown?.billable)} />
				</div>
			)}
		</Card>
	);
};

const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceListRow>> = [
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 1,
		cell: (price) => (
			<Link
				to="/prices/$id"
				params={{ id: price.id }}
				className="domain-row-link"
				title={price.id}
			>
				{formatPriceAmount(price)}
			</Link>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		cell: (price) =>
			price.productName === null ? (
				// The product was soft-deleted; its page is gone.
				<span className="domain-cell--muted">Deleted product</span>
			) : (
				<Link
					to="/products/$id"
					params={{ id: price.productId }}
					className="domain-row-link"
					title={price.productName}
				>
					<span className="domain-cell__clip">{price.productName}</span>
				</Link>
			),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		cell: (price) => formatBilling(price),
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		cell: (price) => PRICING_MODEL_LABELS[price.model],
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 2,
		cell: (price) => {
			const status = priceStatus(price);
			return <StatusBadge tone={statusTone(status)}>{status}</StatusBadge>;
		},
	},
];

// Event name is left out: every row carries this meter's.
const EVENT_COLUMNS: ReadonlyArray<DomainColumn<UsageEventSummary>> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (event) =>
			event.customerId === null ? (
				// No customer carries this external id: it is the only name the event has.
				<span className="domain-row-link__id" translate="no">
					{event.externalCustomerId}
				</span>
			) : (
				<CustomerCell
					id={event.customerId}
					name={event.customerName}
					// CustomerCell joins this into its title, beside the name and id.
					email={event.externalCustomerId}
				/>
			),
	},
	{
		id: "properties",
		header: "Properties",
		kind: "text",
		priority: 3,
		cell: (event) => {
			const properties = formatProperties(event.properties);
			return (
				<span className="domain-cell__clip" translate="no" title={properties}>
					{properties}
				</span>
			);
		},
	},
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.timestamp} />,
	},
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 5 },
	{ kind: "table", title: "Prices on this meter", rows: 2 },
	{ kind: "table", title: "Recent events", rows: 3 },
	{ kind: "fields", title: "Usage for a customer", count: 3 },
];

export const MeterDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useMeter(client, id);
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
		<DetailBackLink to="/meters" search={initialMetersSearch}>
			Meters
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Meters"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { meter, prices, recentEvents } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const activePrices = prices.filter(
		(price) => price.active && price.archivedAt === null,
	).length;

	return (
		<DetailPage title={meter.name} section="Meters">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={meter.name}
				status={<MeterStatusBadge active={meter.active} />}
				meta={[
					<DetailStamp key="event">
						<code translate="no">{meter.eventName}</code>
					</DetailStamp>,
					<CreatedStamp key="created" iso={meter.createdAt} />,
				]}
				id={meter.id}
				idLabel="Copy meter id"
				actions={
					<DetailActions
						menuLabel="More meter actions"
						secondary={[
							{
								id: "rename",
								label: "Rename",
								name: "Rename meter",
								icon: (
									<Pencil
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								),
								disabledReason: readOnly,
								onSelect: () => setRenaming(true),
							},
							...(meter.active
								? []
								: [
										{
											id: "reactivate",
											label: "Reactivate",
											name: "Reactivate meter",
											disabledReason: readOnly,
											onSelect: () => setToggling(true),
										},
									]),
						]}
						menu={
							meter.active
								? [
										{
											id: "retire",
											label: "Retire meter…",
											destructive: true,
											disabledReason: readOnly,
											onSelect: () => setToggling(true),
										},
									]
								: []
						}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<MeterFields detail={detail.data} />
			</Card>

			<RelatedCard
				title="Prices on this meter"
				columns={PRICE_COLUMNS}
				rows={prices}
				empty="No prices for this meter yet."
			/>

			<RelatedCard
				title="Recent events"
				columns={EVENT_COLUMNS}
				rows={recentEvents}
				limit={DETAIL_RELATED_LIMIT}
				empty="No usage events for this meter yet."
				viewAll={
					<Link
						to="/usage-events"
						search={{
							...initialUsageEventsSearch,
							event_name: meter.eventName,
						}}
						className="domain-field__link"
						aria-label={`View all ${meter.eventName} events`}
					>
						View all
					</Link>
				}
			/>

			<MeterUsageCard meterId={meter.id} />

			<MeterRenameSheet
				meter={meter}
				landing={heading}
				open={renaming}
				onOpenChange={setRenaming}
			/>
			<MeterActiveDialog
				meter={meter}
				activePrices={activePrices}
				landing={heading}
				open={toggling}
				onOpenChange={setToggling}
			/>
		</DetailPage>
	);
};
