import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	MeterDetail,
	MeterEventStatus,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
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
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCode } from "../../components/json-code";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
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
import { UsageEventRecordSheet } from "../usage-events/write";
import { MeterCustomerUsage } from "./customer-usage";
import { eventColumns, MeterEventsTable } from "./event-columns";
import { meterAggregation } from "./list";
import { initialMetersSearch } from "./search";
import { MeterUsagePanel, useUsageSeries } from "./usage-panel";
import type { UsageScope } from "./usage-panel";
import { MeterActiveDialog, MeterRenameSheet } from "./write";

const route = getRouteApi("/meters/$id");

const TABLE = "meters";

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };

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

type MeterPriceRow = RelatedRow<"meters.prices">;

const PRICE_COLUMNS: ReadonlyArray<RelatedColumn<MeterPriceRow>> = withIdColumn(
	withSortKeys<MeterPriceRow>(
		[
			{
				id: "price",
				header: "Price",
				kind: "money",
				priority: 1,
				required: true,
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
			{
				id: "created",
				header: "Created",
				kind: "datetime",
				priority: 3,
				cell: (price) => <TimeCell iso={price.createdAt} />,
			},
		],
		{ price: "amount", created: "created" },
	),
	(price) => price.id,
);

type EventRow = UsageEventSummary & { status?: MeterEventStatus };

const EVENT_STATUS: Record<
	MeterEventStatus,
	{ label: string; tone: StatusTone }
> = {
	counted: {
		label: "Counted",
		tone: "positive",
	},
	filtered_out: {
		label: "Filtered out",
		tone: "neutral",
	},
	unknown_customer: {
		label: "No customer",
		tone: "warning",
	},
	canceled: {
		label: "Canceled",
		tone: "neutral",
	},
};

const rejectedColumns = (
	property: string | null,
	unique: boolean,
): ReadonlyArray<DomainColumn<EventRow>> => [
	...eventColumns(property, unique),
	{
		id: "counted",
		header: "Counted",
		kind: "status",
		priority: 1,
		cell: (event) =>
			event.status === undefined ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<StatusBadge tone={EVENT_STATUS[event.status].tone}>
					{EVENT_STATUS[event.status].label}
				</StatusBadge>
			),
	},
];

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Details", count: 4 }],
	main: [
		{ kind: "json", title: "Usage" },
		{ kind: "table", title: "Usage per customer", rows: 3 },
		{ kind: "table", title: "Usage events", rows: 3 },
		{ kind: "table", title: "Rejected events", rows: 2 },
		{ kind: "table", title: "Prices on this meter", rows: 2 },
	],
};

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
				notFound="unknown_meter"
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
		<DetailPage
			title={meter.name}
			section="Meters"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Meter"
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
			}
			aside={
				<>
					<KeyFacts facts={meterFacts(detail.data)} />
				</>
			}
			main={
				<>
					<MeterUsagePanel
						key={`usage-${meter.id}`}
						meter={meter}
						newestEvent={recentEvents[0]?.timestamp ?? null}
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

					<MeterEventsTable meter={meter} />

					<RelatedRecords
						title="Rejected events"
						columns={rejectedColumns(
							meter.aggregation === "COUNT" ? null : meter.aggregationProperty,
							meter.aggregation === "UNIQUE_COUNT",
						)}
						rows={rejectedEvents}
						count={rejectedCount}
						summary={`Checked the newest ${COUNT.format(scannedCount)} ${meter.eventName} events.`}
						empty={`No rejected ${meter.eventName} events.`}
					/>

					<RelatedPagedTable
						relation="meters.prices"
						parentId={meter.id}
						title="Prices on this meter"
						noun="prices"
						columns={PRICE_COLUMNS}
					/>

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
				</>
			}
		/>
	);
};
