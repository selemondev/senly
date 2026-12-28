import * as z from "zod";

import type { PaymentMoney } from "../contract";

export const currencies = ["NGN", "GHS", "KES", "ZAR", "USD", "XOF"] as const;
export const identifier = z
	.string()
	.regex(/^[1-9][0-9]{0,19}$/)
	.refine((id) => id.length < 20 || id <= "18446744073709551615");
export const refundReference = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const wireAmount = (money: PaymentMoney) =>
	money.currency === "XOF" ? money.amount * 100 : money.amount;

export const minorAmount = (money: PaymentMoney) =>
	money.currency === "XOF" ? money.amount / 100 : money.amount;

export function parsePayload(text: string) {
	try {
		const payload: unknown = JSON.parse(
			text,
			(key, value, context?: { source?: string }) => {
				if (
					(key !== "id" && key !== "integration" && key !== "transaction") ||
					!Number.isInteger(value)
				)
					return value;
				return (
					context?.source ??
					(Number.isSafeInteger(value) ? String(value) : null)
				);
			},
		);
		return payload;
	} catch {
		return null;
	}
}

const validationError = z.object({
	status: z.literal(false),
	type: z.literal("validation_error"),
	code: z.string().min(1),
	message: z.string().optional(),
});

export function rejectedRequest(text: string) {
	const error = validationError.safeParse(parsePayload(text));
	return (
		error.success &&
		!/duplicate|already|reference/i.test(
			error.data.code + " " + error.data.message,
		)
	);
}
