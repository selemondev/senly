import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { toKenyanPhoneNumber } from "@senly/shared";
import { defineCommand } from "citty";

import { discoverConfig } from "../core/config";
import {
	type DevApp,
	formatAmount,
	requireConnectedTunnel,
	resolveDevApp,
	withSpinner,
} from "../core/dev-app";
import { CliError, EXIT } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli } from "../core/runner";
import {
	API_EVENTS,
	isApiTriggerEvent,
	request,
	triggerApiEvent,
} from "./trigger-events";

const isDevelopmentOrTest = (nodeEnv: string | undefined): boolean =>
	nodeEnv === "development" || nodeEnv === "dev" || nodeEnv === "test";

const EVENTS = [
	"payment.succeeded",
	"payment.failed",
	"payment.cancelled",
] as const;
type TriggerEvent = (typeof EVENTS)[number];

const isTriggerEvent = (value: string): value is TriggerEvent =>
	EVENTS.some((event) => event === value);

const TEST_CUSTOMER = {
	external_id: "senly-cli-trigger",
	email: "senly-cli-trigger@example.com",
	first_name: "Senly",
	last_name: "Test",
};

const SANDBOX_TEST_PHONE = "+254708374149";

const TEST_AMOUNT = 100;

const OUTCOME_STEPS: Record<
	Exclude<TriggerEvent, "payment.cancelled">,
	string
> = {
	"payment.succeeded": "Enter the PIN to approve.",
	"payment.failed": "Tap Cancel on the prompt.",
};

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

const requireLocalApp = (
	app: DevApp,
	rerun: string,
	allowRemote: boolean,
): void => {
	const host = new URL(app.apiURL).hostname;
	if (
		allowRemote ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "[::1]" ||
		/^127(\.\d{1,3}){3}$/.test(host)
	)
		return;
	throw new CliError({
		code: "APP_NOT_LOCAL",
		message: "trigger only runs against an app on this machine",
		why: `${app.origin} isn't localhost or a loopback address, and trigger writes test records to the app it calls. --allow-remote permits an app on another host.`,
		fix: `${rerun} --url http://localhost:3000`,
		exit: EXIT.refused,
	});
};

const requireAppSecret = (app: DevApp, rerun: string): void => {
	if (app.secret !== undefined) return;
	throw new CliError({
		code: "APP_SECRET_MISSING",
		message: "trigger needs the app's secret",
		why: "The app answers trigger's billing calls only in development, and only with a token derived from its secret. Neither the billing file nor SENLY_WEBHOOK_SECRET sets one.",
		fix: `set SENLY_WEBHOOK_SECRET in .env to the app's secret, run the app with NODE_ENV=development, then run ${rerun}`,
		exit: EXIT.refused,
	});
};

export default defineCommand({
	meta: {
		name: "trigger",
		description:
			"Produce a billing event or a test payment through the local app",
	},
	args: {
		...sharedArgs,
		event: {
			type: "positional",
			description: `The event to produce: ${[...API_EVENTS, ...EVENTS].join(", ")}`,
			required: true,
		},
		phone: {
			type: "string",
			description:
				"Phone number that gets the payment prompt (payment.succeeded and payment.failed)",
			valueHint: "07XXXXXXXX",
		},
		url: {
			type: "string",
			description: "URL of the running app (default: baseURL from the config)",
			valueHint: "url",
		},
		"allow-remote": {
			type: "boolean",
			description:
				"Run against an app that isn't on this machine and write test records to it",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const event = args.event;
		if (isApiTriggerEvent(event)) {
			output.intro(`Trigger ${event}`);
			const rerun = cli("trigger", event);
			const loaded = await discoverConfig({
				cwd: resolve(args.cwd ?? process.cwd()),
				config: args.config,
			});
			if (!isDevelopmentOrTest(process.env.NODE_ENV)) {
				throw new CliError({
					code: "PRODUCTION",
					message: "trigger only runs in development",
					why: `NODE_ENV is ${process.env.NODE_ENV ?? "unset"}, and trigger creates billing records through the app.`,
					fix: `NODE_ENV=development ${rerun}`,
					exit: EXIT.refused,
				});
			}
			const app = resolveDevApp(loaded, { url: args.url, rerun });
			requireAppSecret(app, rerun);
			requireLocalApp(app, rerun, args["allow-remote"] === true);
			await triggerApiEvent({ app, output, event, url: args.url });
			return;
		}
		if (!isTriggerEvent(event)) {
			throw new CliError({
				code: "UNKNOWN_EVENT",
				message: `Unknown event: ${event}`,
				why: `trigger produces one of: ${[...API_EVENTS, ...EVENTS].join(", ")}.`,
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
					why: "The payment prompt goes to this phone, and the PIN or Cancel there decides the outcome.",
					fix: `${rerun} --phone 07XXXXXXXX`,
					exit: EXIT.usage,
				});
			}
			const normalized = toKenyanPhoneNumber(args.phone);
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
		if (!isDevelopmentOrTest(process.env.NODE_ENV)) {
			throw new CliError({
				code: "PRODUCTION",
				message: "trigger only runs in development",
				why: `NODE_ENV is ${process.env.NODE_ENV ?? "unset"}, and trigger creates payments through the app.`,
				fix: `NODE_ENV=development ${rerun}`,
				exit: EXIT.refused,
			});
		}
		const paymentRerun =
			phone === undefined ? rerun : `${rerun} --phone ${phone}`;
		const app = resolveDevApp(loaded, { url: args.url, rerun: paymentRerun });
		requireAppSecret(app, paymentRerun);
		requireLocalApp(app, paymentRerun, args["allow-remote"] === true);
		await withSpinner(
			output,
			"Checking the tunnel",
			() => requireConnectedTunnel(app, EXIT.refused),
			() => "Tunnel connected",
		);
		output.info(
			`Payment events show in ${cli("listen")} while it runs in another terminal.`,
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
				`Open the payment prompt on ${phone}.\n${OUTCOME_STEPS[event]}`,
				"On the phone",
			);
		}
		output.outro(
			event === "payment.cancelled"
				? "Test payment cancelled"
				: `Test payment sent to ${phone}`,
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
