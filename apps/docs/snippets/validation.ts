import { isApiError } from "@senlys/core/errors";

import { billing } from "./billing";

export async function addCustomer(firstName: string, email: string) {
	try {
		return await billing.customers.create({ first_name: firstName, email });
	} catch (error) {
		if (isApiError(error) && error.errorCode === "VALIDATION_ERROR") {
			billing.logger.warn("Customer input rejected", {
				details: error.context,
			});
			return null;
		}
		throw error;
	}
}
