import { Card } from "@senly/ui/react/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	DiscountSummary,
	SubscriptionMeterUsage,
	SubscriptionUpcomingInvoice,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { EmptyCell, TextCell } from "../../components/cells";
import { Field, FieldGrid } from "../../components/detail-fields";
import { RelatedRecords } from "../../components/detail-layout";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedTable } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";
import {
	BENEFIT_GRANT_STATUS_LABELS,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
} from "../benefits/state";
import { discountValueLabel, durationLabel } from "../discounts/write-form";
import { ZonedTime } from "../invoices/related";

const COUNT = new Intl.NumberFormat();

type UpcomingLine = SubscriptionUpcomingInvoice["lines"][number] & {
	id: string;
	currency: string;
};

const UPCOMING_COLUMNS: ReadonlyArray<DomainColumn<UpcomingLine>> = [
	{
		id: "item",
		header: "Item",
		kind: "text",
		priority: 1,
		cell: (line) => (
			<span className="domain-cell__clip" title={line.description}>
				{line.description}
			</span>
		),
	},
	{
		id: "quantity",
		header: "Quantity",
		kind: "count",
		priority: 2,
		cell: (line) => COUNT.format(line.quantity),
	},
	{
		id: "unit",
		header: "Unit price",
		kind: "money",
		priority: 2,
		cell: (line) =>
			line.unitAmount === null ? (
				<span className="domain-cell--muted">
					{line.metered ? "Per usage" : "Tiered"}
				</span>
			) : (
				formatMoney(line.unitAmount, line.currency)
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (line) =>
			line.amount === null ? (
				<span className="domain-cell--muted">
					{line.metered ? "At period end" : "—"}
				</span>
			) : (
				formatMoney(line.amount, line.currency)
			),
	},
];

export const SubscriptionUpcomingCard = ({
	upcoming,
	zone,
}: {
	upcoming: SubscriptionUpcomingInvoice;
	zone: string;
}): ReactElement => {
	const rows: UpcomingLine[] = upcoming.lines.map((line) => ({
		...line,
		id: line.itemId,
		currency: upcoming.currency,
	}));
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Upcoming invoice</h2>
			<FieldGrid>
				<Field
					label="Invoice date"
					value={<ZonedTime iso={upcoming.at} zone={zone} />}
				/>
			</FieldGrid>
			<RelatedTable
				label="Upcoming invoice lines"
				columns={UPCOMING_COLUMNS}
				rows={rows}
			/>
			<dl className="domain-totals">
				<dt data-emphasis data-rule>
					Estimated total
				</dt>
				<dd data-emphasis data-rule>
					{upcoming.total === null
						? "Depends on usage"
						: formatMoney(upcoming.total, upcoming.currency)}
				</dd>
			</dl>
		</Card>
	);
};

type UsageRow = SubscriptionMeterUsage & { id: string };

const AGGREGATION_LABELS = new Map([
	["COUNT", "Event count"],
	["UNIQUE_COUNT", "Unique count"],
	["SUM", "Sum"],
	["MAX", "Maximum"],
	["LAST", "Last value"],
]);

const USAGE_COLUMNS: ReadonlyArray<DomainColumn<UsageRow>> = [
	{
		id: "meter",
		header: "Meter",
		kind: "text",
		priority: 1,
		cell: (row) => (
			<Link
				to="/meters/$id"
				params={{ id: row.meterId }}
				className="domain-field__link"
				title={row.meterId}
			>
				<span className="domain-cell__clip">{row.meterName}</span>
			</Link>
		),
	},
	{
		id: "item",
		header: "Item",
		kind: "text",
		priority: 2,
		cell: (row) => <span className="domain-cell__clip">{row.productName}</span>,
	},
	{
		id: "events",
		header: "Events",
		kind: "count",
		priority: 1,
		cell: (row) => COUNT.format(row.eventCount),
	},
	{
		id: "value",
		header: "Usage",
		kind: "count",
		priority: 1,
		title: (row) => AGGREGATION_LABELS.get(row.aggregation) ?? row.aggregation,
		cell: (row) =>
			row.value === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				COUNT.format(row.value)
			),
	},
	{
		id: "aggregation",
		header: "Counted as",
		kind: "text",
		priority: 3,
		cell: (row) =>
			`${AGGREGATION_LABELS.get(row.aggregation) ?? row.aggregation}${
				row.aggregationProperty === null ? "" : ` of ${row.aggregationProperty}`
			}`,
	},
];

export const SubscriptionUsageCard = ({
	usage,
}: {
	usage: ReadonlyArray<SubscriptionMeterUsage>;
}): ReactElement => {
	const first = usage[0];
	return (
		<RelatedRecords
			title="Metered usage this period"
			columns={USAGE_COLUMNS}
			rows={usage.map((row) => ({ ...row, id: row.itemId }))}
			empty="No usage recorded in this period."
			summary={
				first === undefined ? undefined : (
					<>
						<TimeCell iso={first.periodStart} format="date" />
						{" to "}
						<TimeCell iso={first.periodEnd} format="date" />
					</>
				)
			}
		/>
	);
};

const DISCOUNT_COLUMNS: ReadonlyArray<DomainColumn<DiscountSummary>> = [
	{
		id: "code",
		header: "Code",
		kind: "id",
		priority: 1,
		cell: (discount) => (
			<Link
				to="/discounts/$id"
				params={{ id: discount.id }}
				className="domain-row-link"
				title={discount.id}
			>
				<span className="domain-row-link__id" translate="no">
					{discount.code}
				</span>
			</Link>
		),
	},
	{
		id: "value",
		header: "Discount",
		kind: "text",
		priority: 1,
		cell: (discount) => `${discountValueLabel(discount)} off`,
	},
	{
		id: "duration",
		header: "Duration",
		kind: "text",
		priority: 2,
		cell: (discount) => durationLabel(discount),
	},
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 3,
		cell: (discount) =>
			discount.name ?? <span className="domain-cell--muted">—</span>,
	},
];

export const SubscriptionDiscountsCard = ({
	discounts,
}: {
	discounts: ReadonlyArray<DiscountSummary>;
}): ReactElement => (
	<RelatedRecords
		title="Discount"
		columns={DISCOUNT_COLUMNS}
		rows={discounts}
		empty="No discount applies to this subscription."
	/>
);

const GRANT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"subscriptions.benefit-grants">>
> = [
	{
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		required: true,
		title: (grant) => grant.benefitName,
		cell: (grant) => (
			<Link
				to="/benefit-grants/$id"
				params={{ id: grant.id }}
				className="domain-row-link"
			>
				<span className="domain-cell__clip">{grant.benefitName}</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (grant) => <BenefitGrantStatusBadge status={grant.status} />,
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
		cell: (grant) =>
			grant.fulfillmentStatus === null ? (
				<EmptyCell />
			) : (
				<BenefitDeliveryBadge status={grant.fulfillmentStatus} />
			),
	},
	{
		id: "granted",
		header: "Granted at",
		kind: "datetime",
		priority: 3,
		cell: (grant) => <TimeCell iso={grant.grantedAt} />,
	},
	{
		id: "revoked",
		header: "Revoked at",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (grant) => <TimeCell iso={grant.revokedAt} />,
	},
	{
		id: "error",
		header: "Error",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		title: (grant) => grant.error ?? undefined,
		cell: (grant) => <TextCell value={grant.error} clip />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (grant) => <TimeCell iso={grant.createdAt} />,
	},
];

export const SUBSCRIPTION_BENEFIT_GRANT_COLUMNS = withIdColumn(
	withSortKeys(GRANT_COLUMNS, {
		status: "status",
		granted: "grantedAt",
		created: "created",
	}),
	(grant) => grant.id,
);

export const BENEFIT_GRANT_FILTER_LABELS = {
	status: BENEFIT_GRANT_STATUS_LABELS,
};
