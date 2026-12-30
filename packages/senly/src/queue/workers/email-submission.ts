import { createHash } from "node:crypto";

import type { EmailAdapter, SendParams } from "@senly/email";
import { EmailDeliveryError } from "@senly/email";
import type { Job } from "bullmq";
import * as z from "zod";

import type { EmailContent } from "@/core/emails/brand";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type { PaymentContext } from "@/core/types/context";
import type { EmailJobData } from "@/core/types/queues.interface";
import type { WebhookAlert } from "@/core/webhooks/alerts";

import { unrecoverableError } from "../bullmq";
import {
	EMAIL_SEND_GUARD_TTL_MS,
	UnconfirmedEmailDelivery,
} from "./email-send-guard";
import { RENEWAL_DELIVERY_WINDOW_MS } from "./renewal-reminders";

export type QueuedEmail = (EmailJobData | WebhookAlert) & {
	submission?: { transport: string; sealed?: string };
};

const submissionSchema = z.object({
	transport: z.string(),
	idempotencyKey: z.string(),
	to: z.string(),
	subject: z.string(),
	html: z.string(),
	text: z.string(),
});

const fingerprint = (...parts: unknown[]) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const invalidSubmission = () =>
	unrecoverableError(
		"The saved email no longer matches this delivery. Check the provider before resending.",
	);

type Reminder = Extract<
	EmailJobData,
	{ type: "invoice.payment_retry_upcoming" }
>;

const resolveMessage = async (
	context: PaymentContext,
	adapter: EmailAdapter,
	job: Job<QueuedEmail>,
	reminder: Reminder | null,
	render: () => Promise<EmailContent>,
): Promise<SendParams> => {
	const { data, id } = job;
	if (!id) throw unrecoverableError("Missing email job ID");
	const jobKey = fingerprint(job.queueQualifiedName, id);
	const idempotencyKey = reminder
		? (reminder.delivery_id ?? id)
		: `email-${jobKey}`;
	const transport = fingerprint(
		adapter.provider,
		adapter.deliveryScope,
		adapter.supportsIdempotency ?? false,
		data.type,
		reminder?.customer_id,
		reminder?.data.invoice_id,
		reminder?.data.amount_due,
		reminder?.data.currency,
	);
	if (data.submission && data.submission.transport !== transport)
		throw invalidSubmission();

	if (!adapter.supportsIdempotency) {
		const content = await render();
		if (!data.submission)
			await job.updateData({ ...data, submission: { transport } });
		return { ...content, to: data.to, idempotencyKey };
	}

	const redis = context.options.redis;
	const snapshotKey = reminder?.delivery_id
		? `coord:email:receipt:${reminder.delivery_id}`
		: `coord:email:job:${jobKey}`;
	let sealed = data.submission?.sealed;
	if (data.submission && !sealed) throw invalidSubmission();
	if (
		!sealed &&
		redis.setIfAbsent &&
		(reminder?.delivery_id || job.attemptsStarted > 1)
	)
		sealed = (await redis.get<string>(snapshotKey)) ?? undefined;
	if (!sealed) {
		const content = await render();
		const message = { ...content, to: data.to, idempotencyKey };
		sealed = sealSecret(
			JSON.stringify({ ...message, transport }),
			context.secret,
		);
		if (
			redis.setIfAbsent &&
			!(await redis.setIfAbsent(
				snapshotKey,
				sealed,
				reminder?.delivery_id
					? RENEWAL_DELIVERY_WINDOW_MS
					: EMAIL_SEND_GUARD_TTL_MS,
			))
		) {
			const previous = await redis.get<string>(snapshotKey);
			if (!previous) throw new Error("Could not recover the saved email");
			sealed = previous;
		} else {
			await job.updateData({ ...data, submission: { transport, sealed } });
			return message;
		}
	}
	let saved: z.infer<typeof submissionSchema>;
	try {
		saved = submissionSchema.parse(
			JSON.parse(openSecret(sealed, context.secret)),
		);
	} catch {
		throw invalidSubmission();
	}
	if (
		saved.transport !== transport ||
		saved.idempotencyKey !== idempotencyKey ||
		saved.to !== data.to
	)
		throw invalidSubmission();
	if (!data.submission)
		await job.updateData({ ...data, submission: { transport, sealed } });
	const { subject, html, text } = saved;
	return { subject, html, text, to: data.to, idempotencyKey };
};

export const emailSubmission = (
	context: PaymentContext,
	adapter: EmailAdapter,
	job: Job<QueuedEmail>,
	reminder: Reminder | null,
	render: () => Promise<EmailContent>,
) => {
	const keyed =
		!!adapter.supportsIdempotency &&
		(!reminder?.delivery_id || !!context.options.redis.setIfAbsent);
	return {
		keyed,
		canReplay: keyed && !!job.data.submission?.sealed,
		async prepare() {
			const message = await resolveMessage(
				context,
				adapter,
				job,
				reminder,
				render,
			);
			return async () => {
				try {
					return await adapter.send(message);
				} catch (error) {
					if (
						keyed ||
						(error instanceof EmailDeliveryError && !error.deliveryUnknown)
					)
						throw error;
					throw new UnconfirmedEmailDelivery(
						"Email delivery is unconfirmed. Check the provider before resending.",
					);
				}
			};
		},
	};
};
