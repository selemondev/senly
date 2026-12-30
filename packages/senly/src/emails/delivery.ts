import type {
	EmailAdapter,
	EmailDelivery,
	EmailDeliveryEvent,
	SendResult,
} from "@senly/email";
import { trimTrailing } from "@senly/shared";
import * as z from "zod";

import { realClock } from "../context/clock";
import { stripPrefix } from "../db/utils";
import type { PaymentContext } from "../types/context";
import type { EmailJobData } from "../types/queues.interface";
import type { RedisClient } from "../types/redis";

const MAX_MESSAGES = 10;
const RETENTION_SECONDS = 7 * 24 * 60 * 60;
const unixTime = () => Math.floor(realClock.now().getTime() / 1000);

const reference = z.object({
	id: z.string().min(1),
	type: z.string(),
	submittedAt: z.int(),
});
const references = z.array(reference).max(MAX_MESSAGES);
type Reference = z.infer<typeof reference>;

const feedback = z.object({
	eventId: z.string(),
	id: z.string(),
	deliveryStatus: z.enum([
		"delivered",
		"delayed",
		"bounced",
		"complaint",
		"rejected",
	]),
	occurredAt: z.int(),
	failureCode: z.string().nullable(),
});

export type InvoiceEmailDelivery = Reference & {
	provider: string;
	status:
		| EmailDelivery["status"]
		| EmailDeliveryEvent["deliveryStatus"]
		| "unavailable";
	detail: string | null;
	deliveryAt: number | null;
};

type DeliveryOptions = Pick<PaymentContext["options"], "email" | "redis">;

const deliveryKey = (
	adapter: EmailAdapter,
	category: "invoice" | "message",
	id: string,
) =>
	`email:delivery:${adapter.provider}:${adapter.deliveryScope}:${category}:${id}`;

const store = async <T>(
	redis: RedisClient,
	key: string,
	schema: z.ZodType<T>,
	update: (existing: T | null) => T | null,
) => {
	if (!redis.compareAndSet)
		throw new Error("Email delivery tracking requires Redis compareAndSet");
	for (let attempt = 0; attempt < 12; attempt++) {
		const current = schema.nullable().parse(await redis.get(key));
		const next = update(current);
		if (
			next === null ||
			(await redis.compareAndSet(key, current, next, RETENTION_SECONDS * 1000))
		)
			return;
	}
	throw new Error("Concurrent email delivery updates exceeded the retry limit");
};

export const recordInvoiceEmail = async (
	ctx: {
		options: DeliveryOptions;
		logger: Pick<PaymentContext["logger"], "warn">;
	},
	job: EmailJobData,
	result: SendResult,
): Promise<void> => {
	const { email, redis } = ctx.options;
	if (
		!email?.getDelivery ||
		!email.deliveryScope ||
		email.provider !== result.provider ||
		!result.id ||
		!("invoice_id" in job.data)
	)
		return;
	const invoiceId = stripPrefix(job.data.invoice_id);
	const item = { id: result.id, type: job.type, submittedAt: unixTime() };
	try {
		await store(
			redis,
			deliveryKey(email, "invoice", invoiceId),
			references,
			(current) => {
				if (current?.some((row) => row.id === item.id)) return null;
				return [item, ...(current ?? [])]
					.filter(
						(row) => row.submittedAt > item.submittedAt - RETENTION_SECONDS,
					)
					.sort((a, b) => b.submittedAt - a.submittedAt)
					.slice(0, MAX_MESSAGES);
			},
		);
	} catch {
		ctx.logger.warn("Could not save the email delivery reference", {
			invoice: { invoiceId },
			outcome: "degraded",
		});
	}
};

const priority = {
	delayed: 0,
	delivered: 1,
	rejected: 2,
	bounced: 3,
	complaint: 4,
};

const takesPrecedence = (
	event: EmailDeliveryEvent,
	currentTime: number | null,
	currentStatus: EmailDelivery["deliveryStatus"],
) =>
	currentTime === null ||
	event.occurredAt > currentTime ||
	(event.occurredAt === currentTime &&
		(currentStatus === null ||
			priority[event.deliveryStatus] > priority[currentStatus]));

const readInvoiceDelivery = async (
	redis: RedisClient,
	email: EmailAdapter,
	provider: string,
	item: Reference,
): Promise<InvoiceEmailDelivery> => {
	const [live, event] = await Promise.all([
		email.getDelivery?.(item.id).catch(() => null),
		redis
			.get(deliveryKey(email, "message", item.id))
			.then((raw) => feedback.safeParse(raw).data)
			.catch(() => null),
	]);
	const row = { ...item, provider };
	const status = live?.id === item.id ? live : null;
	if (
		event?.id === item.id &&
		(!status ||
			takesPrecedence(event, status.deliveryAt, status.deliveryStatus))
	) {
		return {
			...row,
			status: event.deliveryStatus,
			detail: event.failureCode,
			deliveryAt: event.occurredAt,
		};
	}
	return {
		...row,
		status: status?.deliveryStatus ?? status?.status ?? "unavailable",
		detail: status?.detail ?? null,
		deliveryAt: status?.deliveryAt ?? null,
	};
};

export const invoiceEmailReader = ({ email, redis }: DeliveryOptions) => {
	const provider = email?.provider;
	if (
		!provider ||
		!email?.getDelivery ||
		!email.deliveryScope ||
		!redis.compareAndSet
	)
		return undefined;
	return async (invoiceId: string): Promise<InvoiceEmailDelivery[]> => {
		const key = deliveryKey(email, "invoice", stripPrefix(invoiceId));
		const items = references.parse((await redis.get(key)) ?? []);
		const cutoff = unixTime() - RETENTION_SECONDS;
		return Promise.all(
			items
				.filter((item) => item.submittedAt > cutoff)
				.map((item) => readInvoiceDelivery(redis, email, provider, item)),
		);
	};
};

export const answerEmailWebhook = async (
	{ email, redis }: DeliveryOptions,
	request: Request,
	basePath: string,
): Promise<Response | null> => {
	if (
		!email?.verifyWebhook ||
		!email.deliveryScope ||
		!email.provider ||
		new URL(request.url).pathname !==
			`${trimTrailing(basePath, "/")}/email/webhook`
	)
		return null;
	if (request.method !== "POST")
		return new Response(null, { status: 405, headers: { allow: "POST" } });
	const event = email.verifyWebhook(
		new Uint8Array(await request.arrayBuffer()),
		request.headers,
	);
	if (!event) return new Response(null, { status: 401 });
	try {
		await store(
			redis,
			deliveryKey(email, "message", event.id),
			feedback,
			(previous) => {
				if (
					previous &&
					(previous.eventId === event.eventId ||
						!takesPrecedence(
							event,
							previous.occurredAt,
							previous.deliveryStatus,
						))
				)
					return null;
				return feedback.parse(event);
			},
		);
		return new Response(null, { status: 204 });
	} catch {
		return new Response(null, { status: 503 });
	}
};
