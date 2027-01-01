import { E164_PHONE_PATTERN } from "@senly/shared";
import type { CountryCode } from "libphonenumber-js";
import { z } from "zod";

export const smsMessage = z.strictObject({
	to: z.string().regex(E164_PHONE_PATTERN),
	text: z.string().refine((value) => value.trim().length > 0),
	idempotencyKey: z.string().trim().min(1),
});

export type SmsMessage = Readonly<z.infer<typeof smsMessage>>;
export type SmsRoute = {
	readonly key?: string;
	readonly countries?: readonly [CountryCode, ...CountryCode[]];
};
const providerMessageId = z.string().min(1);
export const smsSendResult = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("accepted"), providerMessageId }),
	z.strictObject({
		type: z.literal("not_sent"),
		reason: z.enum(["rate_limited", "unavailable", "canceled"]),
		retryAfterMs: z.int().nonnegative().optional(),
	}),
	z.strictObject({
		type: z.literal("rejected"),
		reason: z.enum([
			"invalid_recipient",
			"invalid_sender",
			"invalid_message",
			"authentication",
			"opted_out",
			"provider_rejected",
		]),
	}),
	z.strictObject({
		type: z.literal("unknown"),
		providerMessageId: providerMessageId.optional(),
	}),
]);
export type SmsSendResult = z.infer<typeof smsSendResult>;
export const smsDelivery = z.strictObject({
	providerMessageId,
	status: z.enum(["accepted", "sent", "delivered", "undelivered", "failed"]),
	failureCode: z.string().optional(),
	optedOut: z.literal(true).optional(),
});
export type SmsDelivery = z.infer<typeof smsDelivery>;
export type SmsAttempt = { readonly id: string; readonly attemptId: string };
export type SmsCallback = SmsAttempt & { delivery: SmsDelivery };

export interface SmsTransport {
	readonly accountScope: string;
	send(
		message: SmsMessage & SmsAttempt,
		signal: AbortSignal,
	): Promise<SmsSendResult>;
	getDelivery?(
		providerMessageId: string,
		signal: AbortSignal,
	): Promise<SmsDelivery | null>;
	reconcile?(attempt: SmsAttempt, signal: AbortSignal): Promise<SmsSendResult>;
	verifyWebhook?(
		request: Request,
		signal?: AbortSignal,
	): Promise<SmsCallback | null>;
}

export interface SmsAdapter extends SmsRoute {
	readonly id: string;
	connect(context: { callbackUrl: string }): SmsTransport;
}

export class SmsBodyTooLargeError extends Error {
	readonly name = "SmsBodyTooLargeError";
	readonly code = "SMS_BODY_TOO_LARGE";
	constructor() {
		super("The SMS callback exceeds the provider body limit.");
	}
}
export class SmsBusyError extends Error {
	readonly name = "SmsBusyError";
	readonly code = "SMS_BUSY";
	constructor() {
		super(
			"SMS concurrency limit reached. Retry with the same idempotency key.",
		);
	}
}
