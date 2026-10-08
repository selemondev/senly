import type { CheckoutNetwork } from "../checkout";
import { AirtelMoneyLogo, MpesaLogo } from "../network-logos";

const PHONE_PATTERN = /^[+\d\s]+$/;

export const DEFAULT_NETWORKS: CheckoutNetwork[] = [
	{ id: "airtel-money", label: "Airtel Money", logo: <AirtelMoneyLogo /> },
	{ id: "mpesa", label: "M-Pesa", logo: <MpesaLogo /> },
];

export function validatePhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	if (!PHONE_PATTERN.test(trimmed) || !/\d/.test(trimmed))
		return invalidMessage;
	return null;
}

/** "0712 345 678" → "0712 ···678", enough for the customer to recognise the phone being prompted. */
export function maskPhone(value: string): string {
	const compact = value.replace(/\s+/g, "");
	if (compact.length < 8) return compact;
	return `${compact.slice(0, 4)} ···${compact.slice(-3)}`;
}
