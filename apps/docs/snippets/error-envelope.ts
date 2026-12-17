import type { ApiErrorEnvelope } from "@senlys/core/errors";

export async function readPaymentPage(token: string) {
	const response = await fetch(`/api/billing/pay/${token}`);
	if (response.ok) return response.json();

	// SAFETY: non-ok responses from Senly billing routes return an ApiErrorEnvelope JSON body.
	const { error } = (await response.json()) as ApiErrorEnvelope;
	if (error.code === "VALIDATION_ERROR") {
		throw new Error(`${error.location}.${error.param}: ${error.message}`);
	}
	throw new Error(`${error.code} (${error.status}): ${error.message}`);
}
