import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { defineCommand } from "citty";

import { discoverConfig } from "../core/config";
import {
	apiErrorMessage,
	callApp,
	type DevApp,
	formatAmount,
	readJson,
	requireConnectedTunnel,
	resolveDevApp,
	withSpinner,
} from "../core/dev-app";
import { CliError, EXIT } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli } from "../core/runner";

const EVENTS = [
	"payment.succeeded",
	"payment.failed",
	"payment.cancelled",
] as const;
type TriggerEvent = (typeof EVENTS)[number];

const isTriggerEvent = (value: string): value is TriggerEvent =>
	EVENTS.some((event) => event === value);

/** Reused across runs so test payments collect under one customer. */
const TEST_CUSTOMER = {
	external_id: "senly-cli-trigger",
	email: "senly-cli-trigger@example.com",
	first_name: "Senly",
	last_name: "Test",
};

// The sandbox's documented test party. A cancelled payment is never confirmed, so no prompt is sent to it.
const SANDBOX_TEST_PHONE = "+254708374149";

// One unit of the currency in minor units, the smallest prompt a sandbox accepts.
const TEST_AMOUNT = 100;

const OUTCOME_STEPS: Record<
	Exclude<TriggerEvent, "payment.cancelled">,
	string
> = {
	"payment.succeeded": "Enter your PIN to approve.",
	"payment.failed": "Tap Cancel on the prompt.",
};

/** Accepts 07XXXXXXXX, 01XXXXXXXX, 2547XXXXXXXX or +2547XXXXXXXX, with spaces or dashes; returns +254XXXXXXXXX. */
const normalizePhone = (raw: string): string | null => {
	const digits = raw.replace(/[\s()-]/g, "");
	const match = /^(?:0|\+?254)(\d{9})$/.exec(digits);
	return match ? `+254${match[1]}` : null;
};

/** The fields trigger reads from Senly's payment intent and customer resources. */
interface PaymentIntent {
	id: string;
	amount: number;
	currency: string;
	status: string;
}

interface Customer {
	id: string;
}

interface CustomerList {
	data: Customer[];
}

/** Calls a Senly route and returns its resource, or throws `failure` with the app's error message. */
const request = async <T>(
	app: DevApp,
	path: string,
	init: {
		method: "GET" | "POST";
		body?: object;
		headers?: Record<string, string>;
	},
	failure: string,
): Promise<T> => {
	const response = await callApp(app, path, init);
	const body = await readJson(response);
	if (!response.ok) {
		throw new CliError({
			code: "API_FAILED",
			message: failure,
			why: apiErrorMessage(response, body),
			fix: cli("doctor"),
		});
	}
	// SAFETY: requireConnectedTunnel already proved this is a Senly app, and a 2xx from its route carries the documented resource.
	return body as T;
};

const findOrCreateTestCustomer = async (app: DevApp): Promise<string> => {
	const failure = "Couldn't set up the test customer";
	const list = await request<CustomerList>(
		app,
		`/customers?external_id=${TEST_CUSTOMER.external_id}&limit=1`,
		{ method: "GET" },
		failure,
	);
	const existing = list.data[0];
	if (existing !== undefined) return existing.id;
	const created = await request<Customer>(
		app,
		"/customers",
		{ method: "POST", body: TEST_CUSTOMER },
		failure,
	);
	return created.id;
};

export default defineCommand({
	meta: {
		name: "trigger",
		description: "Run a test payment through your local app",
	},
	args: {
		...sharedArgs,
		event: {
			type: "positional",
			description: `The outcome to produce: ${EVENTS.join(", ")}`,
			required: true,
		},
		phone: {
			type: "string",
			description:
				"Your phone number, which gets the payment prompt (payment.succeeded and payment.failed)",
			valueHint: "07XXXXXXXX",
		},
		url: {
			type: "string",
			description: "Your running app's URL (default: baseURL from the config)",
			valueHint: "url",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const event = args.event;
		if (!isTriggerEvent(event)) {
			throw new CliError({
				code: "UNKNOWN_EVENT",
				message: `Unknown event: ${event}`,
				why: `trigger produces one of: ${EVENTS.join(", ")}.`,
				fix: cli("trigger", "payment.cancelled"),
				exit: EXIT.usage,
			});
		}
		const rerun = cli("trigger", event);

		let phone: string | undefined;
		if (event !== "payment.cancelled") {
			if (args.phone === undefined) {
				throw new CliError({
					code: "PHONE_REQUIRED",
					message: `${event} needs --phone`,
					why: "The payment prompt goes to your phone, and you choose the outcome there.",
					fix: `${rerun} --phone 07XXXXXXXX`,
					exit: EXIT.usage,
				});
			}
			const normalized = normalizePhone(args.phone);
			if (normalized === null) {
				throw new CliError({
					code: "INVALID_PHONE",
					message: `Can't read the phone number ${args.phone}`,
					why: "Use the local form 07XXXXXXXX or the international form +2547XXXXXXXX.",
					fix: `${rerun} --phone 07XXXXXXXX`,
					exit: EXIT.usage,
				});
			}
			phone = normalized;
		}

		output.intro(`Trigger ${event}`);
		const loaded = await discoverConfig({
			cwd: resolve(args.cwd ?? process.cwd()),
			config: args.config,
		});
		// Checked after the config load, which reads NODE_ENV from .env when the shell doesn't set it.
		if (process.env.NODE_ENV === "production") {
			throw new CliError({
				code: "PRODUCTION",
				message: "trigger only runs in development",
				why: "NODE_ENV is production, and trigger creates payments through your app.",
				fix: `NODE_ENV=development ${rerun}`,
				exit: EXIT.refused,
			});
		}
		const app = resolveDevApp(loaded, {
			url: args.url,
			rerun: phone === undefined ? rerun : `${rerun} --phone ${phone}`,
		});
		await withSpinner(
			output,
			"Checking the tunnel",
			() => requireConnectedTunnel(app, EXIT.refused),
			() => "Tunnel connected",
		);
		// listen can't replay past events, so it has to be running before the payment exists.
		output.info(
			`${cli("listen")} only shows events while it runs. Start it in another terminal before you trigger.`,
		);

		const { customerId, created } = await withSpinner(
			output,
			"Creating a test payment",
			async () => {
				const customer = await findOrCreateTestCustomer(app);
				const intent = await request<PaymentIntent>(
					app,
					"/payment_intents",
					{
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
						body: {
							amount: TEST_AMOUNT,
							phone_number: phone ?? SANDBOX_TEST_PHONE,
							customer_id: customer,
							description: `Test ${event} from npx @senly/cli trigger`,
						},
					},
					"Couldn't create the test payment",
				);
				return { customerId: customer, created: intent };
			},
			(result) =>
				`Created payment ${result.created.id} (${formatAmount(result.created.amount, result.created.currency)})`,
		);

		let outcome: PaymentIntent;
		if (event === "payment.cancelled") {
			outcome = await withSpinner(
				output,
				"Cancelling the payment",
				() =>
					request<PaymentIntent>(
						app,
						`/payment_intents/${created.id}/cancel`,
						{
							method: "POST",
							body: { cancellation_reason: "requested_by_customer" },
						},
						"Couldn't cancel the test payment",
					),
				() => "Cancelled it",
			);
		} else {
			outcome = await withSpinner(
				output,
				"Sending the payment prompt",
				() =>
					request<PaymentIntent>(
						app,
						`/payment_intents/${created.id}/confirm`,
						{
							method: "POST",
							headers: { "idempotency-key": randomUUID() },
							body: {},
						},
						"Couldn't send the payment prompt",
					),
				() => `Sent the payment prompt to ${phone}`,
			);
			output.note(
				`Open the payment prompt on your phone.\n${OUTCOME_STEPS[event]}`,
				"On your phone",
			);
		}
		output.outro(
			event === "payment.cancelled"
				? "Test payment cancelled"
				: "Test payment sent to your phone",
		);
		output.result({
			event,
			paymentIntentId: outcome.id,
			customerId,
			amount: outcome.amount,
			currency: outcome.currency,
			status: outcome.status,
		});
	},
});
