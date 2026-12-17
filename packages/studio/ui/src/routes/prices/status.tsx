import type { ReactElement } from "react";

import type {
	PriceStatus,
	PriceSummary,
} from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";

export const priceStatus = (
	price: Pick<PriceSummary, "active" | "archivedAt">,
): PriceStatus =>
	price.archivedAt !== null ? "archived" : price.active ? "active" : "inactive";

export const PRICE_STATUSES: Readonly<
	Record<PriceStatus, { label: string; tone: StatusTone }>
> = {
	active: { label: "Active", tone: "positive" },
	inactive: { label: "Inactive", tone: "neutral" },
	archived: { label: "Archived", tone: "neutral" },
};

export const PriceStatusBadge = ({
	price,
}: {
	price: Pick<PriceSummary, "active" | "archivedAt">;
}): ReactElement => {
	const { label, tone } = PRICE_STATUSES[priceStatus(price)];
	return <StatusBadge tone={tone}>{label}</StatusBadge>;
};
