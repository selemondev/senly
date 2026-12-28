import { type PaymentErrorRegistry } from "@senly/core/errors";
import { MPESA_PROVIDER_ERRORS } from "@senly/provider/daraja/errors";

export const MPESA_REGISTRY = {
	errorWording: () => ({
		describe: () => ({ networks: [{ id: "mpesa", name: "M-PESA" }] }),
		errors: MPESA_PROVIDER_ERRORS,
	}),
} satisfies PaymentErrorRegistry;
