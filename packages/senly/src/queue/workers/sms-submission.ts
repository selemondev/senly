import { createHash } from "node:crypto";

import { E164_PHONE_PATTERN } from "@senly/shared";
import type { Job } from "bullmq";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import { readBillingSms, type BillingSms } from "@/core/sms/billing";
import {
	type DirectSms,
	smsSendResult,
	type SmsQueueData,
	type SmsSender,
	type SmsSendResult,
} from "@/core/sms/sender";
import { SmsWriterOutputError } from "@/core/sms/writers";
import type { PaymentContext } from "@/core/types/context";

import { delayedError, unrecoverableError } from "../bullmq";
import { billingSmsDue } from "./billing-sms";

export type QueuedSms = SmsQueueData & { submission?: string };

const snapshot = z.object({
	key: z.string(),
	recipient: z.string(),
	customerId: z.string(),
	type: z.string(),
	text: z
		.string()
		.refine((value) => value.trim().length > 0)
		.nullable(),
});
const invalidSnapshot = () =>
	unrecoverableError("The saved SMS does not match this delivery.");
const snapshotTtlMs = 24 * 60 * 60_000;
type Delivery = DirectSms | BillingSms;
async function stillSelected(context: PaymentContext, job: Delivery) {
	if (job.source === "billing") return billingSmsDue(context, job);
	const { internalAdapter } = context;
	if (job.source === "plugin") return true;
	if (job.source !== "usage_alert") return false;
	const [alert, customer] = await Promise.all([
		internalAdapter.findUsageAlertById(job.usageAlertId),
		internalAdapter.findCustomerContactById(stripPrefix(job.customer_id)),
	]);
	return (
		alert?.customer_id === job.customer_id &&
		alert.channels.includes("sms") &&
		customer?.phone_number === job.to
	);
}

async function prepare(
	data: Delivery,
	context: PaymentContext,
	job: Job<QueuedSms>,
	render: (data: Delivery) => Promise<string | null>,
) {
	const { id } = job;
	if (!id || !E164_PHONE_PATTERN.test(data.to))
		throw unrecoverableError("Missing SMS job ID or invalid recipient.");
	const key =
		"sms-" +
		createHash("sha256")
			.update(JSON.stringify([job.queueQualifiedName, id]))
			.digest("hex");
	const cacheKey = "coord:sms:job:" + key;
	const { redis } = context.options;
	let sealed = job.data.submission;
	if (!sealed && job.attemptsStarted > 1 && redis.setIfAbsent)
		sealed = (await redis.get<string>(cacheKey)) ?? undefined;
	if (!sealed) {
		let text: string | null;
		try {
			text = await render(data);
		} catch (error) {
			if (error instanceof SmsWriterOutputError)
				throw unrecoverableError(error.message);
			throw new Error("The SMS writer failed before submission.");
		}
		sealed = sealSecret(
			JSON.stringify({
				key,
				recipient: data.to,
				customerId: data.customer_id,
				type: data.type,
				text,
			}),
			context.secret,
		);
		if (
			redis.setIfAbsent &&
			!(await redis.setIfAbsent(cacheKey, sealed, snapshotTtlMs))
		) {
			const saved = await redis.get<string>(cacheKey);
			if (!saved) throw new Error("Could not recover the saved SMS.");
			sealed = saved;
		}
	}
	let saved: z.infer<typeof snapshot>;
	try {
		saved = snapshot.parse(JSON.parse(openSecret(sealed, context.secret)));
	} catch {
		throw invalidSnapshot();
	}
	if (
		saved.key !== key ||
		saved.recipient !== data.to ||
		saved.customerId !== data.customer_id ||
		saved.type !== data.type
	)
		throw invalidSnapshot();
	if (!job.data.submission)
		await job.updateData({ ...job.data, submission: sealed });
	return saved.text === null
		? null
		: { idempotencyKey: key, to: data.to, text: saved.text };
}

export async function deliverSms(
	context: PaymentContext,
	sender: SmsSender,
	job: Job<QueuedSms>,
	token: string | undefined,
	render: (data: Delivery) => Promise<string | null>,
) {
	let delivery: Delivery | null;
	try {
		delivery =
			job.data.source === "billing"
				? readBillingSms(context, job.data, job.id)
				: job.data;
	} catch {
		throw invalidSnapshot();
	}
	if (!delivery) return;
	const message = await prepare(delivery, context, job, render);
	if (!message) return;
	const due = await stillSelected(context, delivery);
	if (!due) return;
	if (due instanceof Date) {
		await job.moveToDelayed(due.getTime(), token);
		throw delayedError();
	}
	let result: SmsSendResult;
	const controller = new AbortController();
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => {
		timeout.reject(new Error("SMS submission timed out."));
		controller.abort();
	}, 15000);
	try {
		result = smsSendResult.parse(
			await Promise.race([
				sender.send(message, controller.signal),
				timeout.promise,
			]),
		);
	} catch (error) {
		if (error instanceof Error && "code" in error) {
			if (error.code === "SMS_BUSY") throw new Error("The SMS sender is busy.");
			if (error.code === "SMS_NO_ROUTE")
				throw unrecoverableError(
					"No configured SMS provider serves this destination.",
				);
			if (error.code === "SMS_INVALID_DESTINATION")
				throw unrecoverableError(
					"Use a possible phone number in E.164 format.",
				);
		}
		throw unrecoverableError(
			"SMS submission is unconfirmed. Check delivery before resending.",
		);
	} finally {
		clearTimeout(timer);
	}
	switch (result.type) {
		case "accepted":
			return;
		case "not_sent": {
			const delay = result.retryAfterMs;
			if (job.attemptsStarted >= (job.opts.attempts ?? 1))
				throw unrecoverableError("The SMS sender exhausted its attempts.");
			if (delay) {
				await job.moveToDelayed(realClock.now().getTime() + delay, token);
				throw delayedError();
			}
			throw new Error("The SMS sender did not submit the message.");
		}
		case "rejected":
			throw unrecoverableError("The SMS sender rejected the message.");
		default:
			throw unrecoverableError(
				"SMS submission is unconfirmed. Check delivery before resending.",
			);
	}
}
