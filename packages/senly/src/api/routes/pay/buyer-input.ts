import * as z from "zod";

export const buyerStablecoinSelection = z.object({
	type: z.literal("stablecoin"),
	network: z.string().trim().min(1),
	asset: z.string().trim().optional().default(""),
});

const phone = z.string().trim().min(1).max(64);
export const transferSelection = z.object({
	selection: buyerStablecoinSelection,
	payment_method: z.never().optional(),
});
export const freeSelection = z.object({
	selection: z.strictObject({ type: z.literal("free") }),
});
const hostedSelection = z.strictObject({
	type: z.literal("hosted"),
	id: z.string().regex(/^[a-f0-9]{64}$/),
});
export const buyerInput = z.strictObject({
	selection: z.discriminatedUnion("type", [
		z.strictObject({
			type: z.literal("mobile_money"),
			channel: z.literal("prompt"),
			network: z.string().min(1),
			quote: z.string().regex(/^[a-f0-9]{64}$/),
			phone,
		}),
		hostedSelection,
	]),
	phone_number: phone.optional(),
	customer: z
		.strictObject({
			email: z.union([z.email().max(254), z.literal("")]).optional(),
			firstName: z.string().optional(),
			lastName: z.string().optional(),
			address: z.string().trim().min(1).max(255).optional(),
		})
		.optional(),
});

export const hostedInvoiceInput = z.strictObject({
	selection: hostedSelection,
	customer: buyerInput.shape.customer,
});
