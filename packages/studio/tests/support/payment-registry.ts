import {
	MPESA_PROVIDER_ERRORS,
	type PaymentErrorRegistry,
} from "@senly/core/errors";

export const MPESA_REGISTRY: PaymentErrorRegistry = {
	registeredAdapter: () => ({
		describe: () => ({ networks: [{ id: "mpesa", name: "M-PESA" }] }),
		errors: MPESA_PROVIDER_ERRORS,
	}),
};
