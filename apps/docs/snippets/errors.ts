import { isApiError } from "@senlys/core/errors";

import { billing } from "./billing";

export async function findCustomer(id: string) {
	try {
		return await billing.customers.retrieve({ id });
	} catch (error) {
		if (isApiError(error) && error.errorCode === "CUSTOMER_NOT_FOUND") {
			return null;
		}
		throw error;
	}
}
