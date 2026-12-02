import { Badge } from "@senly/ui/react/badge";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import type { ReactElement } from "react";

import type {
	MeterSummary,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerCell } from "../../components/customer-cell";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedTable } from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { RELATED_ROWS } from "../../lib/detail-vocabulary";
import { figureLabel, usageByCustomer } from "./usage-series";
import type { CustomerUsage } from "./usage-series";

const COUNT = new Intl.NumberFormat("en-US");

const customerColumns = (
	meter: MeterSummary,
): ReadonlyArray<DomainColumn<CustomerUsage>> => [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (row) =>
			row.customerId === null ? (
				<span className="domain-row-link__id" translate="no">
					{row.id}
				</span>
			) : (
				<CustomerCell
					id={row.customerId}
					name={row.customerName}
					email={row.id}
				/>
			),
	},
	{
		id: "figure",
		header: figureLabel(meter),
		kind: "count",
		priority: 1,
		cell: (row) => COUNT.format(row.figure),
	},
	...(meter.aggregation === "COUNT"
		? []
		: [
				{
					id: "events",
					header: "Events",
					kind: "count",
					priority: 2,
					cell: (row) => COUNT.format(row.events),
				} satisfies DomainColumn<CustomerUsage>,
			]),
	{
		id: "last",
		header: "Last event",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.lastAt} />,
	},
];

export const MeterCustomerUsage = ({
	meter,
	events,
	complete,
	between,
}: {
	meter: MeterSummary;
	events: ReadonlyArray<UsageEventSummary> | undefined;
	complete: boolean;
	between: string;
}): ReactElement => {
	if (events === undefined) {
		return (
			<Card className="domain-card" aria-busy="true">
				<h2 className="domain-card__title">Usage per customer</h2>
				<Skeleton className="domain-line" />
			</Card>
		);
	}
	const rows = usageByCustomer(events, meter);
	const shown = rows.slice(0, RELATED_ROWS);
	return (
		<Card className="domain-card">
			<div className="domain-related__head">
				<h2 className="domain-card__title">
					Usage per customer
					<Badge variant="secondary">{COUNT.format(rows.length)}</Badge>
				</h2>
			</div>
			{complete && rows.length <= shown.length ? null : (
				<p className="domain-related__summary">
					{[
						complete ? null : "Newest events only",
						rows.length > shown.length
							? `Showing the top ${COUNT.format(shown.length)} of ${COUNT.format(rows.length)} customers`
							: null,
					]
						.filter((part) => part !== null)
						.join(" · ")}
				</p>
			)}
			{shown.length === 0 ? (
				<p className="domain-related__empty">
					No <code translate="no">{meter.eventName}</code> events {between}.
				</p>
			) : (
				<RelatedTable
					label="Usage per customer"
					columns={customerColumns(meter)}
					rows={shown}
				/>
			)}
		</Card>
	);
};
