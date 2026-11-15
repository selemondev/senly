import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { METER_EVENT_SCAN } from "../../../../src/lanes/domain/contract";
import type {
	MeterDetail,
	MeterEventStatus,
	PriceListRow,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import {
	KeyFacts,
	RawDataCard,
	RelatedRecords,
} from "../../components/detail-layout";
import type { KeyFact } from "../../components/detail-layout";
import {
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
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { RELATED_ROWS } from "../../lib/detail-vocabulary";
import { orDash } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useMeter } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { priceStatus, PriceStatusBadge } from "../prices/status";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
} from "../products/detail";
import { splitMetered } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";
import { UsageEventRecordSheet } from "../usage-events/write";
import { MeterCustomerUsage } from "./customer-usage";
import { meterAggregation } from "./list";
import { initialMetersSearch } from "./search";
import { MeterUsagePanel, useUsageSeries } from "./usage-panel";
import type { UsageScope } from "./usage-panel";
import { uniqueValue } from "./usage-series";
import { MeterActiveDialog, MeterRenameSheet } from "./write";

const route = getRouteApi("/meters/$id");

const TABLE = "meters";

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const COUNT = new Intl.NumberFormat();

export const MeterStatusBadge = ({
	active,
}: {
	active: boolean;
}): ReactElement => (
	<StatusBadge tone={active ? "positive" : "neutral"}>
		{active ? "Active" : "Inactive"}
	</StatusBadge>
);

const meterFacts = (detail: MeterDetail): KeyFact[] => {
	const { meter, filter } = detail;
	const aggregation = meterAggregation(meter);
	return [
		{ label: "Slug", value: meter.slug, mono: true },
		{ label: "Event name", value: meter.eventName, mono: true },
		{
			label: "Aggregation",
			value:
				aggregation.property === null ? (
					aggregation.label
				) : (
					<>
						{aggregation.label}{" "}
						<span className="domain-field__value--mono" translate="no">
							{aggregation.property}
						</span>
					</>
				),
		},
		{
			label: "Filter",
			hideWhenNull: true,
			value:
				filter === null || filter === undefined ? null : (
					<pre className="domain-metadata__json">
						<JsonCode value={JSON.stringify(filter, null, 2)} />
					</pre>
				),
		},
	];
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
		cell: (price) => <PriceStatusBadge price={price} />,
	},
];

type EventRow = UsageEventSummary & { status?: MeterEventStatus };

const EVENT_STATUS: Record<
	MeterEventStatus,
	{ label: string; tone: StatusTone; hint: string }
> = {
	counted: {
		label: "Counted",
		tone: "positive",
		hint: "Included in this meter's usage totals",
	},
	filtered_out: {
		label: "Filtered out",
		tone: "neutral",
		hint: "Left out because its properties do not match this meter's filter",
	},
	unknown_customer: {
		label: "No customer",
		tone: "warning",
		hint: "Left out because no customer matches the event's customer ID",
	},
	canceled: {
		label: "Canceled",
		tone: "neutral",
		hint: "Left out because the event was canceled",
	},
};

const eventColumns = (
	property: string | null,
	unique: boolean,
	withStatus: boolean,
): ReadonlyArray<DomainColumn<EventRow>> => [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (event) =>
			event.customerId === null ? (
				<span className="domain-row-link__id" translate="no">
					{event.externalCustomerId}
				</span>
			) : (
				<CustomerCell
					id={event.customerId}
					name={event.customerName}
					email={event.externalCustomerId}
				/>
			),
	},
	...(property === null
		? []
		: [
				{
					id: "value",
					header: property.charAt(0).toUpperCase() + property.slice(1),
					kind: unique ? "id" : "count",
					priority: 1,
					cell: (event) => {
						if (unique) {
							const value = uniqueValue(event.properties, property);
							return value === null ? (
								<span className="domain-cell--muted">—</span>
							) : (
								<span translate="no">{value}</span>
							);
						}
						const { value } = splitMetered(event.properties, property);
						return value === null ? (
							<span className="domain-cell--muted">—</span>
						) : (
							COUNT.format(value)
						);
					},
				} satisfies DomainColumn<UsageEventSummary>,
			]),
	{
		id: "properties",
		header: property === null ? "Properties" : "Other properties",
		kind: "text",
		priority: 3,
		title: (event) =>
			splitMetered(event.properties, property).rest || undefined,
		cell: (event) => (
			<span className="domain-cell__clip" translate="no">
				{orDash(splitMetered(event.properties, property).rest)}
			</span>
		),
	},
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.timestamp} />,
	},
	...(withStatus
		? [
				{
					id: "counted",
					header: "Counted",
					kind: "status",
					priority: 1,
					cell: (event) =>
						event.status === undefined ? (
							<span className="domain-cell--muted">—</span>
						) : (
							<StatusBadge
								tone={EVENT_STATUS[event.status].tone}
								title={EVENT_STATUS[event.status].hint}
							>
								{EVENT_STATUS[event.status].label}
							</StatusBadge>
						),
				} satisfies DomainColumn<EventRow>,
			]
		: []),
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "json", title: "Usage" },
	{ kind: "table", title: "Usage per customer", rows: 3 },
	{ kind: "table", title: "Recent events", rows: 3 },
	{ kind: "table", title: "Rejected events", rows: 2 },
	{ kind: "table", title: "Prices on this meter", rows: 2 },
	{ kind: "fields", title: "Details", count: 4 },
];

export const MeterDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useMeter(client, id);
	const [renaming, setRenaming] = useState(false);
	const [toggling, setToggling] = useState(false);
	const [recording, setRecording] = useState(false);
	const [scope, setScope] = useState<UsageScope | null>(null);
	const live = scope?.meterId === id ? scope : null;
	const scoped = live !== null && (live.customer !== null || live.datesEdited);
	const series = useUsageSeries(client, live?.query ?? null);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const active = loaded?.meter.active;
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
			...(active
				? [
						{
							id: "meter.record-usage",
							label: "Record usage for this meter",
							group: "This page",
							keywords: ["usage", "event", "test"],
							run: () => setRecording(true),
						},
					]
				: []),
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

	const {
		meter,
		prices,
		recentEvents,
		rejectedEvents,
		rejectedCount,
		scannedCount,
		filter,
		updatedAt,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const recordReason =
		readOnly ?? (meter.active ? null : "this meter is inactive");
	const activePrices = prices.filter(
		(price) => priceStatus(price) === "active",
	).length;
	const aggregation = meterAggregation(meter);

	return (
		<DetailPage title={meter.name} section="Meters">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Meter"
				title={meter.name}
				status={<MeterStatusBadge active={meter.active} />}
				statusReason={
					meter.active
						? null
						: { text: "Retired: it stops accepting new usage events." }
				}
				meta={[
					<DetailStamp key="event" title="Event name">
						<code translate="no">{meter.eventName}</code>
					</DetailStamp>,
					<DetailStamp key="aggregation" title="Aggregation">
						{aggregation.label}
						{aggregation.property === null ? null : (
							<>
								{" "}
								<code translate="no">{aggregation.property}</code>
							</>
						)}
					</DetailStamp>,
				]}
				createdAt={meter.createdAt}
				updatedAt={updatedAt}
				id={meter.id}
				idSubject="meter ID"
				actions={
					<DetailActions
						menuLabel="More meter actions"
						secondary={[
							{
								id: "record",
								label: "Record usage",
								name: "Record usage for this meter",
								icon: <Plus aria-hidden="true" data-icon="inline-start" />,
								disabledReason: recordReason,
								onSelect: () => setRecording(true),
							},
							{
								id: "rename",
								label: "Rename",
								name: "Rename meter",
								icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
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
						menu={[
							openInDatabaseMenuItem({ table: TABLE, id: meter.id }),
							...(meter.active
								? [
										{
											id: "retire",
											label: "Retire meter…",
											destructive: true,
											disabledReason: readOnly,
											onSelect: () => setToggling(true),
										},
									]
								: []),
						]}
					/>
				}
			/>

			<MeterUsagePanel
				key={`usage-${meter.id}`}
				meter={meter}
				newestEvent={recentEvents[0]?.timestamp ?? null}
				filtered={filter !== null && filter !== undefined}
				onRecord={recordReason === null ? () => setRecording(true) : null}
				onScope={setScope}
			/>

			{live?.customer === null || live === null ? (
				<MeterCustomerUsage
					meter={meter}
					events={series.data?.events}
					complete={series.data?.complete !== false}
					between={live?.between ?? "in the last 30 days"}
				/>
			) : null}

			<RelatedCard
				title="Recent events"
				columns={eventColumns(
					meter.aggregation === "COUNT" ? null : meter.aggregationProperty,
					meter.aggregation === "UNIQUE_COUNT",
					!scoped,
				)}
				rows={
					scoped
						? (series.data?.events.slice(0, RELATED_ROWS) ?? [])
						: recentEvents.slice(0, RELATED_ROWS)
				}
				limit={RELATED_ROWS}
				total={
					scoped
						? series.data?.complete === true
							? series.data.events.length
							: undefined
						: scannedCount < METER_EVENT_SCAN
							? scannedCount
							: undefined
				}
				busy={scoped && series.isFetching}
				empty={
					!scoped || live === null
						? `No ${meter.eventName} events yet. Each event sent through the API with this name appears here.`
						: live.query === null
							? "Fix the dates above to list these events."
							: series.data === undefined
								? "Loading events…"
								: live.customer === null
									? `No ${meter.eventName} events ${live.between}.`
									: `No ${meter.eventName} events for ${live.customer.label ?? "this customer"} ${live.between}.`
				}
				summary={
					scoped
						? undefined
						: "The Counted column shows whether the meter's usage totals include each event."
				}
				viewAll={
					<Link
						to="/usage-events"
						search={{
							...initialUsageEventsSearch,
							event_name: meter.eventName,
							customer: scoped
								? (live?.query?.customer ?? undefined)
								: undefined,
							from: scoped ? live?.query?.from : undefined,
							to: scoped ? live?.query?.to : undefined,
						}}
						className="domain-field__link"
						aria-label={`View all ${meter.eventName} events`}
					>
						View all
					</Link>
				}
			/>

			<RelatedRecords
				title="Rejected events"
				columns={eventColumns(
					meter.aggregation === "COUNT" ? null : meter.aggregationProperty,
					meter.aggregation === "UNIQUE_COUNT",
					true,
				)}
				rows={rejectedEvents}
				count={rejectedCount}
				summary={`Checked the newest ${COUNT.format(scannedCount)} ${meter.eventName} events.`}
				empty={`No ${meter.eventName} event was rejected. Events that fail the filter, name no known customer or were canceled appear here.`}
			/>

			<RelatedCard
				title="Prices on this meter"
				columns={PRICE_COLUMNS}
				rows={prices}
				empty="No prices bill on this meter yet."
			/>

			<KeyFacts facts={meterFacts(detail.data)} />

			<RawDataCard
				table={TABLE}
				id={meter.id}
				record={{ ...meter, filter, updatedAt }}
			/>

			<UsageEventRecordSheet
				key={`record-${meter.id}`}
				open={recording}
				onOpenChange={setRecording}
				eventName={meter.eventName}
				customerId={live?.customer?.id ?? null}
			/>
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
