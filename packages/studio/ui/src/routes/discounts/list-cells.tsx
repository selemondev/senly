import type { ReactElement } from "react";

import type {
	DiscountListRow,
	DiscountState,
} from "../../../../src/lanes/domain/contract";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { formatListDate, formatMoneyCompact } from "../../lib/domain-format";
import { DISCOUNT_STATES } from "./detail";
import {
	DISCOUNT_CURRENCY,
	discountValueLabel,
	durationLabel,
} from "./write-form";

const COUNT = new Intl.NumberFormat("en-US");

export const discountStateReason = (
	discount: Pick<
		DiscountListRow,
		"timesRedeemed" | "maxUses" | "startsAt" | "expiresAt"
	>,
	state: DiscountState,
): string | undefined => {
	switch (state) {
		case "valid":
			return discount.expiresAt === null
				? undefined
				: `Expires ${formatListDate(discount.expiresAt)}`;
		case "scheduled":
			return `Starts ${formatListDate(discount.startsAt)}`;
		case "expired":
			return `Expired ${formatListDate(discount.expiresAt)}`;
		case "used_up":
			return `Redemption limit reached (${COUNT.format(discount.timesRedeemed)} / ${COUNT.format(discount.maxUses ?? discount.timesRedeemed)})`;
		case "inactive":
			return "Deactivated";
	}
};

export const DiscountStatusCell = ({
	discount,
}: {
	discount: DiscountListRow;
}): ReactElement => (
	<StatusCell>
		<StatusBadge
			tone={DISCOUNT_STATES[discount.state].tone}
			title={discountStateReason(discount, discount.state)}
		>
			{DISCOUNT_STATES[discount.state].label}
		</StatusBadge>
	</StatusCell>
);

export const termsText = (
	discount: Pick<
		DiscountListRow,
		"type" | "value" | "duration" | "durationInMonths"
	>,
): string => {
	const value =
		discount.type === "PERCENTAGE"
			? discountValueLabel(discount)
			: formatMoneyCompact(discount.value, DISCOUNT_CURRENCY);
	return `${value} off · ${durationLabel(discount)}`;
};

export const redemptionsText = (
	discount: Pick<DiscountListRow, "timesRedeemed" | "maxUses">,
): string =>
	`${COUNT.format(discount.timesRedeemed)} / ${
		discount.maxUses === null ? "∞" : COUNT.format(discount.maxUses)
	}`;

const plural = (count: number, noun: string): string =>
	`${COUNT.format(count)} ${noun}${count === 1 ? "" : "s"}`;

export const appliesToText = (
	discount: Pick<
		DiscountListRow,
		| "appliesToAllProducts"
		| "appliesToAllPrices"
		| "productCount"
		| "priceCount"
	>,
): string => {
	const parts: string[] = [];
	if (!discount.appliesToAllProducts && discount.productCount > 0) {
		parts.push(plural(discount.productCount, "product"));
	}
	if (!discount.appliesToAllPrices && discount.priceCount > 0) {
		parts.push(plural(discount.priceCount, "price"));
	}
	if (parts.length > 0) return parts.join(", ");
	return discount.appliesToAllProducts && discount.appliesToAllPrices
		? "All products"
		: "None selected";
};

export const restrictionsText = (
	discount: Pick<
		DiscountListRow,
		"firstTimeCustomerOnly" | "minimumAmount" | "maxUsesPerCustomer"
	>,
): string | null => {
	const parts: string[] = [];
	if (discount.firstTimeCustomerOnly) parts.push("First purchase only");
	if (discount.minimumAmount > 0) {
		parts.push(
			`Min ${formatMoneyCompact(discount.minimumAmount, DISCOUNT_CURRENCY)}`,
		);
	}
	if (discount.maxUsesPerCustomer > 0) {
		parts.push(`${COUNT.format(discount.maxUsesPerCustomer)} per customer`);
	}
	return parts.length === 0 ? null : parts.join(" · ");
};
