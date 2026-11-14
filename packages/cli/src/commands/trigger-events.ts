import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import {
	apiErrorAgent,
	apiErrorMessage,
	callApp,
	type DevApp,
	readJson,
	withSpinner,
} from "../core/dev-app";
import { CliError } from "../core/errors";
import type { Output } from "../core/output";
import { plain } from "../core/redact";
import { cli, quote } from "../core/runner";
import type { CommandResult } from "../framework/command";
import { clockPath, clockRequest, type TestClock } from "./clocks/app";
import { iso } from "./clocks/errors";
import { waitForClock } from "./clocks/wait";

export const triggerWait = { timeoutMs: 60_000, intervalMs: 1000 };

const SUCCESS_PHONE = "+254708000001";
const FAILURE_PHONE = "+254708000002";
const TEST_AMOUNT = 100;
const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3600;

type RequestBody = Readonly<Record<string, unknown>>;

interface Created {
	id: string;
}

interface PaymentIntentStatus {
	id: string;
	status: string;
}

interface EventSummary {
	id: string;
	object_type: string | null;
	object_id: string | null;
}

const waited = (): string => {
	const seconds = triggerWait.timeoutMs / 1000;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	if (minutes === 0) return `${seconds}s`;
	return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
};

interface Run {
	app: DevApp;
	output: Output;
	event: string;
	url: string | undefined;
	testClockId: string | null;
}

export const request = async <T>(
	app: DevApp,
	path: string,
	init: {
		method: "GET" | "POST" | "PUT" | "DELETE";
		body?: object;
		headers?: Record<string, string>;
	},
	failure: string,
): Promise<T> => {
	const response = await callApp(app, path, init);
	const body = await readJson(response);
	if (!response.ok) {
		throw new CliError({
			reason: "api_error",
			message: `${failure}.`,
			rows: [["App said", plain(apiErrorMessage(response, body))]],
			fix: { text: "Check the setup with:", command: cli("doctor") },
			agent: apiErrorAgent(body),
		});
	}
	// SAFETY: requireConnectedTunnel or the event list already proved this is a Senly app, and a 2xx from its route carries the documented resource.
	return body as T;
};

const create = (
	run: Run,
	noun: string,
	path: string,
	body: RequestBody,
	idempotent = false,
): Promise<Created> =>
	withSpinner(
		run.output,
		`Creating a test ${noun}`,
		() =>
			request<Created>(
				run.app,
				path,
				{
					method: "POST",
					body,
					headers: idempotent ? { "idempotency-key": randomUUID() } : {},
				},
				`Couldn't create the test ${noun}`,
			),
		(created) => `Created ${noun} ${created.id}`,
	);

const change = (
	run: Run,
	label: string,
	method: "POST" | "PUT" | "DELETE",
	path: string,
	body: RequestBody,
	idempotent = false,
): Promise<Created> =>
	withSpinner(
		run.output,
		label,
		() =>
			request<Created>(
				run.app,
				path,
				{
					method,
					body,
					headers: idempotent ? { "idempotency-key": randomUUID() } : {},
				},
				`Couldn't finish: ${label.toLowerCase()}`,
			),
		() => label,
	);

const testClock = async (run: Run): Promise<TestClock> => {
	const clock = await withSpinner(
		run.output,
		"Creating a test clock",
		() =>
			clockRequest<TestClock>(run.app, "/test_clocks", {
				method: "POST",
				body: {
					name: `trigger ${run.event}`,
					frozen_time: Math.floor(Date.now() / 1000),
				},
			}),
		(created) => `Created test clock ${created.id}`,
	);
	run.testClockId = clock.id;
	return clock;
};

const customer = (run: Run, clock?: TestClock): Promise<Created> =>
	create(run, "customer", "/customers", {
		first_name: "Senly",
		last_name: "Test",
		email: `senly-trigger-${randomUUID().slice(0, 8)}@example.com`,
		...(clock === undefined ? {} : { test_clock_id: clock.id }),
	});

const product = (run: Run): Promise<Created> =>
	create(run, "product", "/products", { name: `Test ${run.event}` });

const paymentIntent = (
	run: Run,
	customerId: string,
	phone: string,
): Promise<Created> =>
	create(
		run,
		"payment",
		"/payment_intents",
		{
			amount: TEST_AMOUNT,
			phone_number: phone,
			customer_id: customerId,
			description: `Test ${run.event} from ${cli("trigger")}`,
		},
		true,
	);

const confirmedPayment = async (run: Run, phone: string): Promise<Created> => {
	const clock = await testClock(run);
	const owner = await customer(run, clock);
	const intent = await paymentIntent(run, owner.id, phone);
	await change(
		run,
		"Confirming the payment",
		"POST",
		`/payment_intents/${intent.id}/confirm`,
		{},
		true,
	);
	return intent;
};

const subscription = async (
	run: Run,
	phone: string,
): Promise<{ clock: TestClock; subscription: Created }> => {
	const clock = await testClock(run);
	const owner = await customer(run, clock);
	const item = await product(run);
	const price = await create(run, "price", "/prices", {
		product_id: item.id,
		unit_amount: TEST_AMOUNT,
		currency: "KES",
		type: "RECURRING",
		billing_interval: "DAY",
		billing_interval_count: 1,
	});
	const method = await create(run, "payment method", "/payment_methods", {
		customer_id: owner.id,
		phone_number: phone,
	});
	const created = await create(run, "subscription", "/subscriptions", {
		customer_id: owner.id,
		items: [{ price_id: price.id, quantity: 1 }],
		payment_method_id: method.id,
	});
	return { clock, subscription: created };
};

const renew = async (run: Run, phone: string): Promise<void> => {
	const { clock } = await subscription(run, phone);
	const to = clock.frozen_time + DAY_SECONDS + HOUR_SECONDS;
	await withSpinner(
		run.output,
		"Advancing the test clock past the first renewal",
		async () => {
			await clockRequest<TestClock>(
				run.app,
				clockPath(clock.id, "advance"),
				{ method: "POST", body: { to } },
				{ test_clock_id: clock.id },
			);
			return waitForClock({
				app: run.app,
				id: clock.id,
				timeoutMs: triggerWait.timeoutMs,
				intervalMs: triggerWait.intervalMs,
				resume: [
					cli("clocks", "advance", clock.id, "--to", iso(to), "--wait"),
					...(run.url === undefined ? [] : ["--url", quote(run.url)]),
				].join(" "),
			});
		},
		() => "Ran the first renewal",
	);
};

const succeededPayment = async (run: Run): Promise<Created> => {
	const intent = await confirmedPayment(run, SUCCESS_PHONE);
	await withSpinner(
		run.output,
		"Waiting for the payment to succeed",
		async () => {
			const deadline = Date.now() + triggerWait.timeoutMs;
			for (;;) {
				const current = await request<PaymentIntentStatus>(
					run.app,
					`/payment_intents/${intent.id}`,
					{ method: "GET" },
					"Couldn't read the test payment",
				);
				if (current.status === "SUCCEEDED") return;
				if (current.status === "FAILED" || current.status === "CANCELED")
					throw new CliError({
						reason: "api_error",
						message: `Can't refund test payment ${intent.id}. It ended ${current.status}.`,
						rows: [["Needs", "a payment that succeeded"]],
						fix: { text: "Check the setup with:", command: cli("doctor") },
					});
				if (Date.now() >= deadline)
					throw new CliError({
						reason: "timeout",
						message: `Failed to see test payment ${intent.id} succeed. It stayed ${current.status}.`,
						rows: [
							["Waited", waited()],
							["Needs", "the app's Senly worker running"],
						],
						fix: { text: "Check the setup with:", command: cli("doctor") },
					});
				await sleep(triggerWait.intervalMs);
			}
		},
		() => "Payment succeeded",
	);
	return intent;
};

const refund = async (run: Run): Promise<void> => {
	const intent = await succeededPayment(run);
	await create(
		run,
		"refund",
		"/refunds",
		{ payment_intent_id: intent.id },
		true,
	);
};

const subscriptionThen =
	(label: string, path: string, method: "POST" | "PUT", body: RequestBody) =>
	async (run: Run): Promise<void> => {
		const { subscription: created } = await subscription(run, SUCCESS_PHONE);
		await change(
			run,
			label,
			method,
			`/subscriptions/${created.id}${path}`,
			body,
		);
	};

const FIXTURES = {
	"customer.created": async (run: Run) => {
		await customer(run);
	},
	"customer.updated": async (run: Run) => {
		const created = await customer(run);
		await change(
			run,
			"Updating the customer",
			"PUT",
			`/customers/${created.id}`,
			{
				metadata: { trigger: run.event },
			},
		);
	},
	"customer.deleted": async (run: Run) => {
		const created = await customer(run);
		await change(
			run,
			"Deleting the customer",
			"DELETE",
			`/customers/${created.id}`,
			{},
		);
	},
	"product.created": async (run: Run) => {
		await product(run);
	},
	"price.created": async (run: Run) => {
		const item = await product(run);
		await create(run, "price", "/prices", {
			product_id: item.id,
			unit_amount: TEST_AMOUNT,
			currency: "KES",
			type: "ONE_TIME",
		});
	},
	"payment_method.created": async (run: Run) => {
		const owner = await customer(run);
		await create(run, "payment method", "/payment_methods", {
			customer_id: owner.id,
			phone_number: SUCCESS_PHONE,
		});
	},
	"payment_intent.created": async (run: Run) => {
		const owner = await customer(run);
		await paymentIntent(run, owner.id, SUCCESS_PHONE);
	},
	"payment_intent.canceled": async (run: Run) => {
		const owner = await customer(run);
		const intent = await paymentIntent(run, owner.id, SUCCESS_PHONE);
		await change(
			run,
			"Cancelling the payment",
			"POST",
			`/payment_intents/${intent.id}/cancel`,
			{ cancellation_reason: "requested_by_customer" },
		);
	},
	"payment_intent.succeeded": async (run: Run) => {
		await confirmedPayment(run, SUCCESS_PHONE);
	},
	"payment_intent.failed": async (run: Run) => {
		await confirmedPayment(run, FAILURE_PHONE);
	},
	"subscription.created": async (run: Run) => {
		await subscription(run, SUCCESS_PHONE);
	},
	"subscription.updated": subscriptionThen(
		"Updating the subscription",
		"",
		"PUT",
		{ metadata: { trigger: "subscription.updated" } },
	),
	"subscription.canceled": subscriptionThen(
		"Cancelling the subscription",
		"/cancel",
		"POST",
		{ cancel_at_period_end: false },
	),
	"invoice.created": (run: Run) => renew(run, SUCCESS_PHONE),
	"invoice.finalized": (run: Run) => renew(run, SUCCESS_PHONE),
	"invoice.paid": (run: Run) => renew(run, SUCCESS_PHONE),
	"invoice.payment_failed": (run: Run) => renew(run, FAILURE_PHONE),
	"refund.created": refund,
	"refund.succeeded": refund,
} satisfies Record<string, (run: Run) => Promise<void>>;

export type ApiTriggerEvent = keyof typeof FIXTURES;

export const API_EVENTS = Object.keys(FIXTURES) as ApiTriggerEvent[];

export const isApiTriggerEvent = (value: string): value is ApiTriggerEvent =>
	Object.hasOwn(FIXTURES, value);

const latestEventId = async (app: DevApp): Promise<string | undefined> => {
	const page = await request<{ data: EventSummary[] }>(
		app,
		"/events?limit=1",
		{ method: "GET" },
		"Couldn't read the app's events",
	);
	return page.data[0]?.id;
};

const waitForEvent = async (
	app: DevApp,
	type: string,
	after: string | undefined,
): Promise<EventSummary> => {
	const query = `type=${type}&limit=1${after === undefined ? "" : `&ending_before=${encodeURIComponent(after)}`}`;
	const deadline = Date.now() + triggerWait.timeoutMs;
	for (;;) {
		const page = await request<{ data: EventSummary[] }>(
			app,
			`/events?${query}`,
			{ method: "GET" },
			"Couldn't read the app's events",
		);
		const found = page.data[0];
		if (found !== undefined) return found;
		if (Date.now() >= deadline) {
			throw new CliError({
				reason: "timeout",
				message: `Failed to see ${type}. No event arrived.`,
				rows: [
					["Waited", waited()],
					["Needs", "the app's Senly worker running"],
				],
				fix: { text: "Check the setup with:", command: cli("doctor") },
			});
		}
		await sleep(triggerWait.intervalMs);
	}
};

export const triggerApiEvent = async (input: {
	app: DevApp;
	output: Output;
	event: ApiTriggerEvent;
	url: string | undefined;
}): Promise<CommandResult> => {
	const { app, output, event, url } = input;
	const after = await latestEventId(app);
	const run: Run = { app, output, event, url, testClockId: null };
	await FIXTURES[event](run);
	const found = await withSpinner(
		output,
		`Waiting for ${event}`,
		() => waitForEvent(app, event, after),
		(summary) => `The app recorded ${event} ${summary.id}`,
	);
	output.receipt("Triggered", event);
	return {
		json: {
			event: {
				type: event,
				id: found.id,
				objectType: found.object_type ?? null,
				objectId: found.object_id ?? null,
				testClockId: run.testClockId,
			},
			outcome: "accepted",
		},
		text: found.id,
	};
};
