import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	MeterDetail,
	UsageEventRow,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell, IdCell } from "../../components/cells";
import { CustomerCell } from "../../components/customer-cell";
import type { DomainColumn } from "../../components/domain-columns";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StreamTimeCell } from "../../components/time-cell";
import { orDash } from "../../lib/domain-format";
import { splitMetered } from "../usage-events/list";
import { uniqueValue } from "./usage-series";

const COUNT = new Intl.NumberFormat();

export const eventColumns = (
	property: string | null,
	unique: boolean,
): ReadonlyArray<DomainColumn<UsageEventSummary>> => [
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		required: true,
		cell: (event) => <StreamTimeCell iso={event.timestamp} />,
	},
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
								<EmptyCell />
							) : (
								<span translate="no">{value}</span>
							);
						}
						const { value } = splitMetered(event.properties, property);
						return value === null ? <EmptyCell /> : COUNT.format(value);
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
];

export const MeterEventsTable = ({
	meter,
}: {
	meter: MeterDetail["meter"];
}): ReactElement => {
	const { aggregation, aggregationProperty } = meter;
	const columns = useMemo<ReadonlyArray<RelatedColumn<UsageEventRow>>>(
		() =>
			withIdColumn(
				withSortKeys<UsageEventRow>(
					[
						...eventColumns(
							aggregation === "COUNT" ? null : aggregationProperty,
							aggregation === "UNIQUE_COUNT",
						),
						{
							id: "received",
							header: "Received",
							kind: "datetime",
							priority: 3,
							cell: (event) => <StreamTimeCell iso={event.createdAt} />,
						},
						{
							id: "idempotencyKey",
							header: "Idempotency key",
							kind: "id",
							priority: 3,
							hiddenByDefault: true,
							cell: (event) => (
								<IdCell
									value={event.idempotencyKey}
									subject="idempotency key"
								/>
							),
						},
					],
					{ timestamp: "timestamp", received: "created" },
				),
				(event) => event.id,
				false,
			),
		[aggregation, aggregationProperty],
	);
	return (
		<RelatedPagedTable
			relation="meters.events"
			parentId={meter.id}
			title="Usage events"
			noun="usage events"
			empty={`No ${meter.eventName} events yet.`}
			columns={columns}
		/>
	);
};
