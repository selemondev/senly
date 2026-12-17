import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import { deliveryColumns } from "../../components/delivery-columns";
import type { DeliveryScope } from "../../components/delivery-columns";
import { withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { DELIVERY_STATUS_LABELS } from "../../lib/domain-labels";
import { ResendDeliveryButton } from "./delivery-actions";

const DELIVERY_SORT_KEYS = {
	created: "created",
	status: "status",
	attempts: "attempts",
	duration: "responseTime",
};

const relatedDeliveryColumns = (
	scope: DeliveryScope,
): RelatedColumn<DeliverySummary>[] =>
	withSortKeys(
		deliveryColumns(scope).map((column) =>
			column.id === "id" ? { ...column, hiddenByDefault: true } : column,
		),
		DELIVERY_SORT_KEYS,
	);

export const ENDPOINT_DELIVERY_TABLE_COLUMNS =
	relatedDeliveryColumns("endpoint");

export const EVENT_DELIVERY_TABLE_COLUMNS: RelatedColumn<DeliverySummary>[] = [
	...relatedDeliveryColumns("event"),
	{
		id: "actions",
		header: "Actions",
		kind: "status",
		priority: 1,
		hideHeader: true,
		required: true,
		cell: (delivery) => <ResendDeliveryButton delivery={delivery} />,
	},
];

export const DELIVERY_FILTER_LABELS = { status: DELIVERY_STATUS_LABELS };
