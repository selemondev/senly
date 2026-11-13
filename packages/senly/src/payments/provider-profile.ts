import { ApiError } from "@senly/errors";
import type { PaymentProvider as ProviderId } from "@senly/shared";
import { LedgerAccount, PaymentProviders } from "@senly/shared";

import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";

import {
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	quantizeToUnit,
	refuseUnchargeableAmount,
} from "./money-scale";
import type { PaymentProvider, ProviderRegistry } from "./provider-registry";

export type ProviderProfile = Pick<
	PaymentProvider,
	"accountId" | "clearingAccount" | "amounts"
>;

export const DARAJA_PROFILE: ProviderProfile = {
	accountId: DARAJA_PROVIDER_ACCOUNT_ID,
	clearingAccount: LedgerAccount.MPESA_CLEARING,
	amounts: {
		unit: KES_MINOR_UNITS_PER_SHILLING,
		assertChargeable: refuseUnchargeableAmount,
		assertRefundable: (requested, refundable) => {
			if (requested !== refundable && !isWholeShillingAmount(requested)) {
				throw new ApiError(
					`M-PESA reverses whole shillings only: refund amount ${requested} must be a multiple of ${KES_MINOR_UNITS_PER_SHILLING}, or the full refundable balance ${refundable}`,
					"REFUND_AMOUNT_NOT_WHOLE_SHILLINGS",
					400,
				);
			}
		},
	},
};

// Trade-off: the Daraja profile is core data, so contexts without a registry still resolve it.
export const providerProfile = (
	registry: ProviderRegistry | undefined,
	id: ProviderId,
): ProviderProfile => {
	const registered = registry?.get(id);
	if (registered) return registered;
	if (id === PaymentProviders.DARAJA) return DARAJA_PROFILE;
	throw new ApiError(
		`Provider ${id} is not supported`,
		"PAYMENT_PROVIDER_NOT_SUPPORTED",
		400,
	);
};

export const quantizeForProvider = (
	profile: ProviderProfile,
	minorUnits: number,
): number => quantizeToUnit(minorUnits, profile.amounts.unit);
