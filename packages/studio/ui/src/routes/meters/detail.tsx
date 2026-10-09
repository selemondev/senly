import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	MeterDetail,
	PriceListRow,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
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
import { orDash, statusTone } from "../../lib/domain-format";
import { useMeter } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { priceStatus } from "../prices/detail";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
} from "../products/detail";
import { splitMetered } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";
import { UsageEventRecordSheet } from "../usage-events/write";
import { meterAggregation } from "./list";
import { initialMetersSearch } from "./search";
import { MeterUsagePanel, useUsageSeries } from "./usage-panel";
import type { UsageScope } from "./usage-panel";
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

/** Event name is left out: every row carries this meter's. The counted property gets its own number column. */
const eventColumns = (
	property: string | null,
): ReadonlyArray<DomainColumn<UsageEventSummary>> => [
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
	...(property === null
		? []
		: [
				{
					id: "value",
					header: property.charAt(0).toUpperCase() + property.slice(1),
					kind: "count",
					priority: 1,
					cell: (event) => {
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
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "json", title: "Usage" },
	{ kind: "table", title: "Prices on this meter", rows: 2 },
	{ kind: "table", title: "Recent events", rows: 3 },
	{ kind: "fields", title: "Details", count: 5 },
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
	// A scope from the previous meter's panel is dropped until this one's reports.
	const live = scope?.meterId === id ? scope : null;
	const scoped = live !== null && (live.customer !== null || live.datesEdited);
	// The same read as the chart's, so both share one cache entry.
	const scopedEvents = useUsageSeries(
		client,
		scoped ? (live?.query ?? null) : null,
	);
	// Retire and Reactivate swap the button that opened them, so focus lands here instead.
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

	const { meter, prices, recentEvents, filter } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	// The record sheet offers only active meters' event names.
	const recordReason =
		readOnly ?? (meter.active ? null : "this meter is inactive");
	const activePrices = prices.filter(
		(price) => price.active && price.archivedAt === null,
	).length;
	const aggregation = meterAggregation(meter);

	return (
		<DetailPage title={meter.name} section="Meters">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={meter.name}
				status={<MeterStatusBadge active={meter.active} />}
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
					<CreatedStamp key="created" iso={meter.createdAt} />,
				]}
				id={meter.id}
				idLabel="Copy meter id"
				actions={
					<DetailActions
						menuLabel="More meter actions"
						secondary={[
							{
								id: "record",
								label: "Record usage",
								name: "Record usage for this meter",
								icon: (
									<Plus size={13} aria-hidden="true" data-icon="inline-start" />
								),
								disabledReason: recordReason,
								onSelect: () => setRecording(true),
							},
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

			{/* Keyed, like the record sheet, so another meter's page starts unfiltered. */}
			<MeterUsagePanel
				key={`usage-${meter.id}`}
				meter={meter}
				newestEvent={recentEvents[0]?.timestamp ?? null}
				filtered={filter !== null && filter !== undefined}
				onRecord={recordReason === null ? () => setRecording(true) : null}
				onScope={setScope}
			/>

			<RelatedCard
				title="Recent events"
				columns={eventColumns(
					meter.aggregation === "COUNT" ? null : meter.aggregationProperty,
				)}
				rows={
					scoped
						? (scopedEvents.data?.events.slice(0, DETAIL_RELATED_LIMIT) ?? [])
						: recentEvents
				}
				limit={DETAIL_RELATED_LIMIT}
				total={
					scoped && scopedEvents.data?.complete === true
						? scopedEvents.data.events.length
						: undefined
				}
				busy={scoped && scopedEvents.isFetching}
				empty={
					!scoped || live === null
						? `No ${meter.eventName} events yet.`
						: live.query === null
							? "Fix the dates above to list these events."
							: scopedEvents.data === undefined
								? "Loading events…"
								: live.customer === null
									? `No ${meter.eventName} events ${live.between}.`
									: `No ${meter.eventName} events for ${live.customer.label ?? "this customer"} ${live.between}.`
				}
				viewAll={
					<Link
						to="/usage-events"
						search={{
							...initialUsageEventsSearch,
							event_name: meter.eventName,
							...(scoped && live?.query
								? {
										customer: live.query.customer ?? undefined,
										from: live.query.from,
										to: live.query.to,
									}
								: {}),
						}}
						className="domain-field__link"
						aria-label={`View all ${meter.eventName} events`}
					>
						View all
					</Link>
				}
			/>

			<RelatedCard
				title="Prices on this meter"
				columns={PRICE_COLUMNS}
				rows={prices}
				empty="No prices bill on this meter yet."
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<MeterFields detail={detail.data} />
			</Card>

			{/* Keyed so another meter's page never opens with this one's draft. */}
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
