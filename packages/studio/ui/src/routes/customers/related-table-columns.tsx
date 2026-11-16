import { Badge } from "@senly/ui/badge";
import { Link } from "@tanstack/react-router";

import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { EmptyCell, TextCell } from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { formatListDate, shortId } from "../../lib/domain-format";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { cancelsAtPeriodEnd } from "../subscriptions/actions";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { formatPlanAmount, periodEnd } from "../subscriptions/format";

type SubscriptionRow = RelatedRow<"customers.subscriptions">;
type PaymentMethodRow = RelatedRow<"customers.payment-methods">;

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<SubscriptionRow>> = [
	{
		id: "id",
		header: "Subscription",
		kind: "id",
		priority: 1,
		required: true,
		title: (row) => row.id,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				className="domain-row-link"
				title={row.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(row.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => (
			<StatusCell
				note={
					cancelsAtPeriodEnd(row) && row.currentPeriodEnd !== null
						? `cancels ${formatListDate(row.currentPeriodEnd)}`
						: null
				}
			>
				<SubscriptionStatusBadge status={row.status} />
			</StatusCell>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 2,
		cell: (row) => (
			<TextCell value={row.plan === null ? null : row.plan.productName} clip />
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (row) => formatPlanAmount(row.plan),
	},
	{
		id: "periodEnd",
		header: "Period end",
		kind: "date",
		priority: 2,
		cell: (row) => {
			const end = periodEnd(row);
			return end === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={end.at} format="date" prefix={end.prefix} />
			);
		},
	},
	{
		id: "collection",
		header: "Collection method",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		cell: (row) => COLLECTION_METHOD_LABELS[row.collectionMethod],
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} testClock={row.testClock} />,
	},
];

export const SUBSCRIPTION_LIST_TABLE_COLUMNS: RelatedColumn<SubscriptionRow>[] =
	withIdColumn(
		withSortKeys(SUBSCRIPTION_COLUMNS, {
			status: "status",
			periodEnd: "periodEnd",
			created: "created",
		}),
		(row) => row.id,
	);

const PAYMENT_METHOD_COLUMNS: ReadonlyArray<DomainColumn<PaymentMethodRow>> = [
	{
		id: "phone",
		header: "Phone",
		kind: "id",
		priority: 1,
		required: true,
		title: (row) =>
			row.state === "default"
				? `${row.phoneNumber} · Default`
				: row.phoneNumber,
		cell: (row) => (
			<span className="domain-cell__label">
				<Link
					to="/payment-methods/$id"
					params={{ id: row.id }}
					className="domain-row-link"
				>
					<span className="domain-row-link__id" translate="no">
						{row.phoneNumber}
					</span>
				</Link>
				{row.state === "default" ? (
					<Badge variant="outline">Default</Badge>
				) : null}
			</span>
		),
	},
	{
		id: "lastUsed",
		header: "Last used",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.lastUsedAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const PAYMENT_METHOD_LIST_TABLE_COLUMNS: RelatedColumn<PaymentMethodRow>[] =
	withIdColumn(
		withSortKeys(PAYMENT_METHOD_COLUMNS, {
			lastUsed: "lastUsed",
			created: "created",
		}),
		(row) => row.id,
	);
