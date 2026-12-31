import { randomUUID } from "node:crypto";

import { toKenyanPhoneNumber } from "@senly/shared";

import { requireMatchingCore } from "../core/app-version";
import { discoverConfig, providerSettings } from "../core/config";
import {
	type DevApp,
	formatAmount,
	requireConnectedTunnel,
	resolveDevApp,
	withSpinner,
} from "../core/dev-app";
import { CliError } from "../core/errors";
import { parsePhone, PHONE_FORMS } from "../core/phone";
import type { Prompts } from "../core/prompt";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	API_EVENTS,
	isApiTriggerEvent,
	normalizeCurrencyOption,
	request,
	resolveTriggerOption,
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

const TEST_AMOUNT = 100;

const OUTCOME_STEPS: Record<
	Exclude<TriggerEvent, "payment.cancelled">,
	string
> = {
	"payment.succeeded": "Enter the PIN to approve.",
	"payment.failed": "Tap Cancel on the prompt.",
};

interface TriggerPaymentIntentBody {
	amount: number;
	currency: string;
	customer_id: string;
	description: string;
	phone_number?: string;
}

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

const requireProductionSafe = (rerun: string, creates: string): void => {
	if (isDevelopmentOrTest(process.env.NODE_ENV)) return;
	throw new CliError({
		reason: "production_app",
		message: `Can't run trigger. NODE_ENV is ${process.env.NODE_ENV ?? "unset"}.`,
		rows: [
			["Needs", "NODE_ENV=development"],
			["Why", `trigger creates ${creates} through the app`],
		],
		fix: { text: "Run:", command: `NODE_ENV=development ${rerun}` },
	});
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
		reason: "app_not_local",
		message: `Can't run trigger against ${app.origin}. It isn't on this machine.`,
		rows: [
			["Why", "trigger writes test records to the app it calls"],
			["Override", "--allow-remote"],
		],
		fix: { text: "Run:", command: `${rerun} --url http://localhost:3000` },
		data: { origin: app.origin },
	});
};

const requireAppSecret = (app: DevApp, rerun: string): void => {
	if (app.secret !== undefined) return;
	throw new CliError({
		reason: "app_secret_missing",
		message: "Can't call the app. trigger needs the app's secret.",
		rows: [
			["Needs", "SENLY_SECRET in .env, set to the app's secret"],
			["Also needs", "the app running with NODE_ENV=development"],
		],
		fix: { text: "Set the secret, then run:", command: rerun },
	});
};

export default defineCommand({
	name: "trigger",
	summary: "Send a test event through the running app",
	args: {
		event: {
			summary: "Event to send, such as payment.succeeded",
			required: true,
			prompt: (prompts: Prompts) =>
				prompts.autocomplete({
					option: "event",
					message: "Which test event do you want to send?",
					placeholder: "Search payments, customers, invoices…",
					options: [...API_EVENTS, ...EVENTS].map((value) => ({
						value,
						hint: isTriggerEvent(value)
							? "Payment through the tunnel"
							: "Create test records",
					})),
					maxItems: 7,
				}),
		},
	},
	options: {
		network: {
			type: "string",
			hint: "<NETWORK>",
			summary:
				"Use this payment network instead of the first active or simulated option",
		},
		currency: {
			type: "string",
			hint: "<CURRENCY>",
			summary: "Use this 3-letter ISO currency code",
		},
		phone: {
			type: "string",
			hint: "<PHONE>",
			summary: "Send the payment prompt to this phone",
		},
		url: {
			type: "string",
			hint: "<URL>",
			summary: "Use this app URL instead of baseURL from the billing file",
		},
		"allow-remote": {
			type: "boolean",
			summary: "Write test records to an app on another host",
		},
	},
	examples: [
		"npx @senly/cli trigger payment.succeeded --currency KES --phone 0712345678",
		"npx @senly/cli trigger payment.cancelled --currency USD --network base-sepolia",
		"npx @senly/cli trigger customer.created --json",
	],
	notes: [
		`Events: ${[...API_EVENTS, ...EVENTS].join(", ")}.`,
		"When --network is omitted, trigger uses the first active or simulated option for --currency.",
		"Push-prompt payment.succeeded and payment.failed events need --phone.",
		"Prints the event id, or the payment id for payment events.",
	],
	context: ["billing-file", "app"],
	result: t.object({
		event: t.object({
			type: t.string("Event type"),
			id: t.optional(t.string("Event id")),
			objectType: t.optional(
				t.nullable(t.string("Type of the event's object")),
			),
			objectId: t.optional(t.nullable(t.string("Id of the event's object"))),
			testClockId: t.optional(
				t.nullable(t.string("Test clock the fixtures ran on")),
			),
			paymentIntentId: t.optional(t.string("Test payment id")),
			customerId: t.optional(t.string("Test customer id")),
			amount: t.optional(t.integer("Payment amount in minor units")),
			currency: t.optional(t.string("Payment currency")),
			network: t.optional(t.string("Payment network")),
			status: t.optional(t.string("Payment status")),
		}),
		outcome: t.enum(["accepted"], "What the app did with the request"),
	}),
	run: async ({ args, options, cwd, output, mode, prompts }) => {
		const event = args.event;
		if (!isApiTriggerEvent(event) && !isTriggerEvent(event)) {
			throw new CliError({
				reason: "unknown_event",
				message: `Can't trigger ${event}. It isn't a known event.`,
				rows: [["Known events", [...API_EVENTS, ...EVENTS].join(", ")]],
				fix: { text: "Run:", command: cli("trigger", "payment.cancelled") },
				data: { event },
			});
		}
		const rerun = cli("trigger", event);
		const currency = normalizeCurrencyOption(options.currency, rerun);
		let phone =
			options.phone === undefined
				? undefined
				: parsePhone(options.phone, `${rerun} --phone 07XXXXXXXX`);

		if (isApiTriggerEvent(event)) {
			const loaded = await discoverConfig({ cwd, config: options.config });
			requireProductionSafe(rerun, "billing records");
			const app = resolveDevApp(loaded, { url: options.url, rerun });
			await requireMatchingCore(cwd, rerun);
			requireAppSecret(app, rerun);
			requireLocalApp(app, rerun, options["allow-remote"]);
			return triggerApiEvent({
				app,
				output,
				event,
				url: options.url,
				settings: providerSettings(loaded),
				currency,
				network: options.network,
				phone,
			});
		}

		const loaded = await discoverConfig({ cwd, config: options.config });
		requireProductionSafe(rerun, "payments");
		const paymentRerun =
			phone === undefined ? rerun : `${rerun} --phone ${phone}`;
		const app = resolveDevApp(loaded, {
			url: options.url,
			rerun: paymentRerun,
		});
		await requireMatchingCore(cwd, paymentRerun);
		requireAppSecret(app, paymentRerun);
		requireLocalApp(app, paymentRerun, options["allow-remote"]);
		let option: Awaited<ReturnType<typeof resolveTriggerOption>>;
		if (event !== "payment.cancelled" && phone === undefined) {
			option = await resolveTriggerOption({
				app,
				settings: providerSettings(loaded),
				currency,
				network: options.network,
				rerun: paymentRerun,
			});
			if (
				option.flow === "PUSH_PROMPT" &&
				mode.interactive &&
				mode.stdout.tty
			) {
				const entered = await prompts.text({
					option: "--phone",
					message: `Phone number for the ${option.network} test payment prompt`,
					placeholder: "07XXXXXXXX",
					validate: (value) =>
						toKenyanPhoneNumber(value ?? "") === null
							? `Enter ${PHONE_FORMS}`
							: undefined,
				});
				phone = parsePhone(entered, `${rerun} --phone 07XXXXXXXX`);
			}
			if (option.flow === "PUSH_PROMPT" && phone === undefined) {
				throw new CliError({
					reason: "missing_phone",
					message: `Can't trigger ${event}. It needs --phone.`,
					rows: [
						[
							"Why",
							"the payment prompt goes to this phone, and the PIN or Cancel there decides the outcome",
						],
					],
					fix: { text: "Run:", command: `${rerun} --phone 07XXXXXXXX` },
				});
			}
			await withSpinner(
				output,
				"Checking the tunnel",
				() => requireConnectedTunnel(app),
				() => "Tunnel connected",
			);
		} else {
			await withSpinner(
				output,
				"Checking the tunnel",
				() => requireConnectedTunnel(app),
				() => "Tunnel connected",
			);
			option = await resolveTriggerOption({
				app,
				settings: providerSettings(loaded),
				currency,
				network: options.network,
				rerun: paymentRerun,
			});
		}
		output.info(
			`Payment events show in ${cli("listen")} while it runs in another terminal.`,
		);

		const { customerId, created } = await withSpinner(
			output,
			"Creating a test payment",
			async () => {
				const customer = await findOrCreateTestCustomer(app);
				const intentBody: TriggerPaymentIntentBody = {
					amount: TEST_AMOUNT,
					currency: option.currency,
					customer_id: customer,
					description: `Test ${event} from npx @senly/cli trigger`,
				};
				if (phone !== undefined) intentBody.phone_number = phone;
				const intent = await request<PaymentIntent>(
					app,
					"/payment_intents",
					{
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
						body: intentBody,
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
			const confirmPayload =
				option.methodType === "stablecoin"
					? {
							payment_method: {
								type: "stablecoin",
								network: option.network,
								asset: option.asset,
							},
						}
					: {
							payment_method: {
								type: "mobile_money",
								network: option.network,
								phone,
							},
						};
			outcome = await withSpinner(
				output,
				option.flow === "PAYER_TRANSFER"
					? `Preparing ${option.network} transfer`
					: "Sending the payment prompt",
				() =>
					request<PaymentIntent>(
						app,
						`/payment_intents/${created.id}/confirm`,
						{
							method: "POST",
							headers: { "idempotency-key": randomUUID() },
							body: confirmPayload,
						},
						option.flow === "PAYER_TRANSFER"
							? "Couldn't prepare the payment transfer"
							: "Couldn't send the payment prompt",
					),
				() =>
					option.flow === "PAYER_TRANSFER"
						? `Prepared ${option.network} transfer`
						: `Sent the payment prompt to ${phone}`,
			);
			if (option.flow === "PUSH_PROMPT" && phone !== undefined) {
				output.note(
					`Open the payment prompt on ${phone}.\n${OUTCOME_STEPS[event]}`,
					"On the phone",
				);
			}
		}
		if (mode.interactive && mode.stdout.tty) {
			output.rows([
				["Requested event", event],
				["Network", plain(option.network)],
				["Payment status", plain(outcome.status)],
			]);
		} else output.receipt("Triggered", event);
		return {
			json: {
				event: {
					type: event,
					paymentIntentId: outcome.id,
					customerId,
					amount: outcome.amount,
					currency: outcome.currency,
					network: option.network,
					status: outcome.status,
				},
				outcome: "accepted",
			},
			text: outcome.id,
		};
	},
});
