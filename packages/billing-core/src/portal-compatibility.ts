// November portal responses predate network metadata.
export function novemberPaymentNetwork(provider: string | undefined) {
	if (provider === "DARAJA")
		return { id: "mpesa", label: "M-Pesa", currency: "KES" };
}
