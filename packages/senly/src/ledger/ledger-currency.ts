import { ApiError } from "@senly/errors";
import { type Currency, isCurrency } from "@senly/shared";

import { resolveSchemaVersion } from "@/core/schemas/registry";
import type { ApiVersion } from "@/core/utils/version";

export const ledgerCurrency = (
	code: string,
	version?: ApiVersion,
): Currency => {
	if (!isCurrency(code)) {
		throw new ApiError(
			"A ledger entry has an unknown currency.",
			"LEDGER_CURRENCY_INVALID",
			500,
			{ currency: code },
		);
	}
	if (
		version &&
		!resolveSchemaVersion(version).publishedCurrencySchema.safeParse(code)
			.success
	) {
		throw new ApiError(
			`API version ${version} cannot report ledger entries in ${code}.`,
			"LEDGER_CURRENCY_UNSUPPORTED",
			409,
			{ currency: code, api_version: version },
		);
	}
	return code;
};
