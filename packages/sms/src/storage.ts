import { z } from "zod";

import { smsSendResult, smsDelivery } from "./contract.js";

export const smsId = z
	.string()
	.regex(
		/^sms_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
	);
export const attemptId = z.uuidv4();
const digest = z.hash("sha256");
const timestamp = z.int().nonnegative();
const state = z.union([
	z.strictObject({ type: z.literal("claimed") }),
	z.strictObject({ type: z.literal("sending") }),
	z.strictObject({ type: z.literal("delivery"), delivery: smsDelivery }),
	smsSendResult,
]);
const attempt = z.strictObject({
	provider: z.string().min(1),
	accountScope: digest,
	attemptId,
	state,
	startedAt: timestamp.default(0),
	deadlineAt: timestamp.optional(),
	completedAt: timestamp.optional(),
	retryAt: timestamp.optional(),
});
export const storedSms = attempt.extend({
	id: smsId,
	keyHash: digest,
	fingerprint: digest,
	recipientHash: digest.optional(),
	version: z.int().nonnegative(),
	createdAt: timestamp.default(0),
	updatedAt: timestamp.default(0),
	history: z.array(attempt).default([]),
});
export type StoredSms = z.infer<typeof storedSms>;
export interface SmsStorage {
	insert(record: StoredSms): Promise<boolean>;
	read(id: string): Promise<StoredSms | null>;
	findByKey(keyHash: string): Promise<StoredSms | null>;
	startDispatch(
		claim: StoredSms,
		deadlineAt: number,
	): Promise<StoredSms | null>;
	compareAndSet(expectedVersion: number, next: StoredSms): Promise<boolean>;
	isSuppressed(recipientHash: string): Promise<boolean>;
	setSuppressed(recipientHash: string, suppressed: boolean): Promise<void>;
	prune(before: number, limit: number): Promise<number>;
}
