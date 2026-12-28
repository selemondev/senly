import { ApiError } from "@senly/errors";
import { isActiveCurrency } from "@senly/shared";

export function requireSaleCurrency(currency: string): void {
	if (!isActiveCurrency(currency))
		throw new ApiError(
			"Choose a currency available for new sales.",
			"VALIDATION_ERROR",
			400,
			{ param: "currency" },
		);
}
