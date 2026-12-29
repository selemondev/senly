import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { inspectProviders } from "@senly/core";
import { providersByKey } from "@senly/provider";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";

import type { providerSettings } from "../core/config";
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

const TEST_AMOUNT = 100;
const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3600;
const CURRENCY_CODE = /^[A-Z]{3}$/u;

export interface TriggerPaymentOption {
	provider: string;
	network: string;
	asset: string;
	currency: string;
	methodType: "mobile_money" | "stablecoin";
	flow: "PUSH_PROMPT" | "PAYER_TRANSFER";
	simulated: boolean;
}

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

type RequestBody = { readonly [key: string]: JsonValue | undefined };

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

interface ProviderReportAsset {
	id?: string;
	symbol?: string;
	unit?: string;
	currency?: string;
}

type ProviderReportAssetEntry = string | ProviderReportAsset;

interface ProviderReportNetwork {
	id?: string;
	slug?: string;
	state?: string;
	simulated?: boolean;
	flow?: string;
	assets?: ReadonlyArray<ProviderReportAssetEntry>;
}

interface ProviderReportEntry {
	id?: string;
	adapterId?: string;
	key?: string;
	simulated?: boolean;
	networks?: ReadonlyArray<ProviderReportNetwork>;
}

interface ProviderReportPayload {
	currencies?: ReadonlyArray<string>;
	providers?: ReadonlyArray<ProviderReportEntry>;
}

const isAssetString = (entry: ProviderReportAssetEntry): entry is string =>
	String(entry) === entry;

const inferMethodType = (
	flow: string | undefined,
	asset: string,
	currency: string,
): "mobile_money" | "stablecoin" => {
	if (flow === "PAYER_TRANSFER") return "stablecoin";
	if (flow === "PUSH_PROMPT") return "mobile_money";
	if (asset === currency) {
		return "mobile_money";
	}
	return "stablecoin";
};

const optionsFromReportBody = (
	body: ProviderReportPayload | undefined,
): TriggerPaymentOption[] => {
	const providers = body?.providers;
	if (!Array.isArray(providers)) return [];
	const reportCurrencies: string[] = [];
	if (Array.isArray(body?.currencies)) {
		for (const raw of body.currencies) {
			const code = raw.trim().toUpperCase();
			if (CURRENCY_CODE.test(code)) reportCurrencies.push(code);
		}
	}
	const catalogNetworks = PROVIDER_CATALOG.flatMap((entry) => entry.networks);
	const active: TriggerPaymentOption[] = [];
	const simulated: TriggerPaymentOption[] = [];
	for (const provider of providers) {
		const networks = provider.networks;
		if (!Array.isArray(networks)) continue;
		const providerId =
			provider.id ?? provider.adapterId ?? provider.key ?? "provider";
		const providerSimulated = provider.simulated === true;
		for (const network of networks) {
			const networkId = network.id ?? network.slug;
			if (networkId === undefined || networkId === "") continue;
			const state = network.state;
			const isSimulated =
				providerSimulated ||
				network.simulated === true ||
				state === "simulated";
			if (state !== undefined && state !== "active" && !isSimulated) continue;
			const assets = Array.isArray(network.assets) ? network.assets : [];
			const catalogNetwork = catalogNetworks.find(
				(entry) =>
					entry.id === networkId ||
					entry.slug === networkId ||
					entry.slug === network.slug,
			);
			const flowRaw = network.flow ?? catalogNetwork?.flow;
			for (const assetEntry of assets) {
				let unit: string | undefined;
				let symbol: string | undefined;
				if (isAssetString(assetEntry)) {
					const lowered = assetEntry.toLowerCase();
					const catalogAsset = catalogNetwork?.assets.find(
						(candidate) =>
							candidate.symbol.toLowerCase() === lowered ||
							candidate.unit.toLowerCase() === lowered,
					);
					if (catalogAsset !== undefined) {
						unit = catalogAsset.unit.toUpperCase();
						symbol = catalogAsset.symbol;
					} else {
						const upper = assetEntry.toUpperCase();
						if (CURRENCY_CODE.test(upper)) {
							unit = upper;
							symbol = upper;
						} else {
							const matchedCurrency =
								reportCurrencies.find((code) => upper.startsWith(code)) ??
								(reportCurrencies.length === 1
									? reportCurrencies[0]
									: undefined);
							if (matchedCurrency !== undefined) {
								unit = matchedCurrency;
								symbol = assetEntry;
							}
						}
					}
				} else {
					const rawUnit = assetEntry.unit ?? assetEntry.currency;
					unit = rawUnit?.toUpperCase();
					symbol = assetEntry.symbol ?? assetEntry.id ?? unit;
				}
				if (!unit || !symbol) continue;
				const methodType = inferMethodType(flowRaw, symbol, unit);
				const option: TriggerPaymentOption = {
					provider: providerId,
					network: networkId,
					asset: symbol,
					currency: unit,
					methodType,
					flow: methodType === "stablecoin" ? "PAYER_TRANSFER" : "PUSH_PROMPT",
					simulated: isSimulated,
				};
				(isSimulated ? simulated : active).push(option);
			}
		}
	}
	return [...active, ...simulated];
};

const catalogSimulatedOptions = (): TriggerPaymentOption[] => {
	const options: TriggerPaymentOption[] = [];
	for (const provider of PROVIDER_CATALOG) {
		for (const network of provider.networks) {
			for (const asset of network.assets) {
				const methodType = inferMethodType(
					network.flow,
					asset.symbol,
					asset.unit,
				);
				options.push({
					provider: provider.adapterId,
					network: network.id,
					asset: asset.symbol,
					currency: asset.unit.toUpperCase(),
					methodType,
					flow: methodType === "stablecoin" ? "PAYER_TRANSFER" : "PUSH_PROMPT",
					simulated: true,
				});
			}
		}
	}
	return options;
};

type TriggerSettings = ReturnType<typeof providerSettings>;

const configuredOptions = async (
	settings: TriggerSettings,
): Promise<TriggerPaymentOption[]> => {
	const report = await inspectProviders(settings);
	const definitions = providersByKey(settings.providers ?? []);
	const options: TriggerPaymentOption[] = [];
	for (const provider of report.providers) {
		const definition = definitions[provider.key];
		if (!definition) continue;
		for (const network of provider.networks) {
			if (network.state !== "active" && !provider.testClockOnly) continue;
			if ("type" in definition) {
				const registered = definition
					.catalog()
					.networks.find((entry) => entry.id === network.id);
				for (const asset of registered?.assets ?? []) {
					if (!network.assets.includes(asset.symbol)) continue;
					options.push({
						provider: provider.adapterId,
						network: network.id,
						asset: asset.symbol,
						currency: asset.unit,
						methodType: "stablecoin",
						flow: "PAYER_TRANSFER",
						simulated: false,
					});
				}
				continue;
			}
			for (const [channel, method] of Object.entries(definition.methods)) {
				if ((method.network ?? channel) !== network.id) continue;
				if (method.flow !== "PUSH_PROMPT" && method.flow !== "PAYER_TRANSFER")
					continue;
				for (const currency of method.currencies) {
					options.push({
						provider: provider.key,
						network: network.id,
						asset: method.asset ?? currency,
						currency,
						methodType:
							method.flow === "PUSH_PROMPT" ? "mobile_money" : "stablecoin",
						flow: method.flow,
						simulated: provider.testClockOnly === true,
					});
				}
			}
		}
	}
	return options;
};

export const normalizeCurrencyOption = (
	raw: string | undefined,
	rerun: string,
): string | undefined => {
	if (raw === undefined) return undefined;
	const currency = raw.trim().toUpperCase();
	if (CURRENCY_CODE.test(currency)) return currency;
	throw new CliError({
		reason: "invalid_currency",
		message: `Can't use --currency ${raw}.`,
		rows: [["Expected", "a 3-letter ISO currency code such as KES or USD"]],
		fix: { text: "Run:", command: `${rerun} --currency USD` },
		data: { option: "currency", value: raw },
	});
};

export const resolveTriggerOption = async (input: {
	app?: DevApp;
	settings: TriggerSettings;
	currency?: string | undefined;
	network?: string | undefined;
	rerun: string;
}): Promise<TriggerPaymentOption> => {
	const currency = normalizeCurrencyOption(input.currency, input.rerun);
	const network = input.network?.trim() || undefined;

	if (input.settings.providers !== undefined) {
		const registered = await configuredOptions(input.settings);
		const match = registered.find(
			(option) =>
				(network === undefined || option.network === network) &&
				(currency === undefined || option.currency === currency),
		);
		if (match) return match;
		throw new CliError({
			reason: "no_network_option",
			message: "No registered payment prompt or transfer matches this trigger.",
			fix: {
				text: "Check the available payment networks:",
				command: cli("providers", "status"),
			},
			data: { currency: currency ?? null, network: network ?? null },
		});
	}

	let reportOptions: TriggerPaymentOption[] = [];
	if (input.app !== undefined) {
		try {
			const response = await callApp(input.app, "/provider_report", {
				method: "GET",
			});
			if (response.ok) {
				// SAFETY: GET /provider_report responds with the ProviderReportPayload JSON object.
				const report = (await readJson(response)) as
					| ProviderReportPayload
					| undefined;
				reportOptions = optionsFromReportBody(report);
			}
		} catch {
			reportOptions = [];
		}
	}

	const seen = new Set<string>();
	const ordered: TriggerPaymentOption[] = [];
	for (const option of [...reportOptions, ...catalogSimulatedOptions()]) {
		const key = `${option.network}\u0000${option.currency}\u0000${option.asset}`;
		if (seen.has(key)) continue;
		seen.add(key);
		ordered.push(option);
	}

	if (network !== undefined) {
		const exact = ordered.find(
			(option) =>
				option.network === network &&
				(currency === undefined || option.currency === currency),
		);
		if (exact !== undefined) return exact;
		const byNetwork = ordered.find((option) => option.network === network);
		if (byNetwork !== undefined) {
			return {
				...byNetwork,
				currency: currency ?? byNetwork.currency,
			};
		}
		if (currency !== undefined) {
			return {
				provider: network,
				network,
				asset: currency,
				currency,
				methodType: "mobile_money",
				flow: "PUSH_PROMPT",
				simulated: true,
			};
		}
		throw new CliError({
			reason: "no_network_option",
			message: `Can't determine a currency for network ${network}.`,
			rows: [["Needs", "--currency with an unknown network"]],
			fix: {
				text: "Pass the currency:",
				command: `${input.rerun} --network ${network} --currency USD`,
			},
			data: { network },
		});
	}

	const matching =
		currency === undefined
			? ordered
			: ordered.filter((option) => option.currency === currency);
	const first = matching[0];
	if (first !== undefined) return first;

	throw new CliError({
		reason: "no_network_option",
		message:
			currency === undefined
				? "Can't find an active or simulated payment option."
				: `Can't find an active or simulated payment option for ${currency}.`,
		rows: [
			[
				"Available currencies",
				[...new Set(ordered.map((option) => option.currency))].join(", ") ||
					"none",
			],
		],
		fix: {
			text: "Pass a network explicitly:",
			command: `${input.rerun}${currency ? ` --currency ${currency}` : ""} --network <NETWORK>`,
		},
		data: { currency: currency ?? null },
	});
};

interface Run {
	app: DevApp;
	output: Output;
	event: string;
	url: string | undefined;
	testClockId: string | null;
	option: TriggerPaymentOption | null;
	phone: string | undefined;
}

const requireOption = async (
	run: Run,
	settings: TriggerSettings,
	currency: string | undefined,
	network: string | undefined,
): Promise<TriggerPaymentOption> => {
	if (run.option !== null) return run.option;
	run.option = await resolveTriggerOption({
		app: run.app,
		settings,
		currency,
		network,
		rerun: cli("trigger", run.event),
	});
	return run.option;
};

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

const queuePaymentOutcome = async (
	run: Run,
	clock: TestClock,
	network: string,
	outcome: "success" | "insufficient_funds",
): Promise<void> => {
	await clockRequest<TestClock>(
		run.app,
		clockPath(clock.id, "outcomes"),
		{
			method: "POST",
			body: { outcomes: [{ kind: "payment", network, outcome }] },
		},
		{ test_clock_id: clock.id, kind: "payment" },
	);
};

type TriggerCustomerBody = {
	first_name: string;
	last_name: string;
	email: string;
	test_clock_id?: string;
};

const customer = (run: Run, clock?: TestClock): Promise<Created> => {
	const body: TriggerCustomerBody = {
		first_name: "Senly",
		last_name: "Test",
		email: `senly-trigger-${randomUUID().slice(0, 8)}@example.com`,
	};
	if (clock !== undefined) body.test_clock_id = clock.id;
	return create(run, "customer", "/customers", body);
};

const product = (run: Run): Promise<Created> =>
	create(run, "product", "/products", {
		name: `Test ${run.event} ${randomUUID().slice(0, 8)}`,
	});

type TriggerConfirmBody = {
	payment_method?:
		| { type: "stablecoin"; network: string; asset: string }
		| { type: "mobile_money"; network: string; phone: string };
};

type TriggerIntentBody = {
	amount: number;
	currency: string;
	customer_id: string;
	description: string;
	phone_number?: string;
};

type TriggerMethodBody = {
	customer_id: string;
	provider: string;
	phone_number?: string;
};

const requirePhone = (run: Run, option: TriggerPaymentOption): string => {
	if (run.phone === undefined) {
		throw new CliError({
			reason: "missing_phone",
			message: `Can't trigger ${run.event}. It needs --phone for ${option.network}.`,
			rows: [["Why", "creating a payment method requires a phone number"]],
			fix: {
				text: "Run:",
				command: `${cli("trigger", run.event)} --phone 07XXXXXXXX`,
			},
		});
	}
	return run.phone;
};

const buildPaymentMethodBody = (
	run: Run,
	customerId: string,
	option: TriggerPaymentOption,
): TriggerMethodBody => ({
	customer_id: customerId,
	provider: option.provider,
	phone_number: requirePhone(run, option),
});

type TriggerEventJson = {
	type: ApiTriggerEvent;
	id: string;
	objectType: string | null;
	objectId: string | null;
	testClockId: string | null;
	currency?: string;
	network?: string;
};

const confirmBody = (
	option: TriggerPaymentOption,
	phone: string | undefined,
): TriggerConfirmBody => {
	if (option.methodType === "stablecoin") {
		return {
			payment_method: {
				type: "stablecoin",
				network: option.network,
				asset: option.asset,
			},
		};
	}
	if (phone !== undefined) {
		return {
			payment_method: {
				type: "mobile_money",
				network: option.network,
				phone,
			},
		};
	}
	return {};
};

const paymentIntent = (
	run: Run,
	customerId: string,
	option: TriggerPaymentOption,
): Promise<Created> => {
	const body: TriggerIntentBody = {
		amount: TEST_AMOUNT,
		currency: option.currency,
		customer_id: customerId,
		description: `Test ${run.event} from ${cli("trigger")}`,
	};
	if (run.phone !== undefined) body.phone_number = run.phone;
	return create(run, "payment", "/payment_intents", body, true);
};

const confirmedPayment = async (
	run: Run,
	option: TriggerPaymentOption,
	outcome: "success" | "insufficient_funds",
): Promise<Created> => {
	const clock = await testClock(run);
	await queuePaymentOutcome(run, clock, option.network, outcome);
	const owner = await customer(run, clock);
	const intent = await paymentIntent(run, owner.id, option);
	await change(
		run,
		"Confirming the payment",
		"POST",
		`/payment_intents/${intent.id}/confirm`,
		confirmBody(option, run.phone),
		true,
	);
	return intent;
};

const subscription = async (
	run: Run,
	option: TriggerPaymentOption,
	outcome: "success" | "insufficient_funds",
): Promise<{ clock: TestClock; customer: Created; subscription: Created }> => {
	if (option.flow === "PUSH_PROMPT") requirePhone(run, option);
	const clock = await testClock(run);
	await queuePaymentOutcome(run, clock, option.network, outcome);
	const owner = await customer(run, clock);
	const item = await product(run);
	const price = await create(run, "price", "/prices", {
		product_id: item.id,
		unit_amount: TEST_AMOUNT,
		currency: option.currency,
		type: "RECURRING",
		billing_interval: "DAY",
		billing_interval_count: 1,
	});
	const created =
		option.flow === "PUSH_PROMPT"
			? await create(
					run,
					"subscription",
					"/subscriptions",
					{
						customer_id: owner.id,
						items: [{ price_id: price.id, quantity: 1 }],
						payment_method_id: (
							await create(
								run,
								"payment method",
								"/payment_methods",
								buildPaymentMethodBody(run, owner.id, option),
							)
						).id,
					},
					true,
				)
			: await create(
					run,
					"subscription",
					"/subscriptions",
					{
						customer_id: owner.id,
						items: [{ price_id: price.id, quantity: 1 }],
						collection_method: "SEND_INVOICE",
						days_until_due: 7,
					},
					true,
				);
	return { clock, customer: owner, subscription: created };
};

const renew = async (
	run: Run,
	option: TriggerPaymentOption,
	outcome: "success" | "insufficient_funds",
): Promise<void> => {
	const first = await subscription(
		run,
		option,
		option.flow === "PUSH_PROMPT" ? "success" : outcome,
	);
	const { clock } = first;
	if (option.flow === "PUSH_PROMPT") {
		const page = await request<{ data: Created[] }>(
			run.app,
			`/payment_intents?customer_id=${first.customer.id}&limit=1`,
			{ method: "GET" },
			"Couldn't read the subscription's first payment",
		);
		const intent = page.data[0];
		if (intent === undefined)
			throw new CliError({
				reason: "api_error",
				message: `Can't trigger ${run.event}. Subscription ${first.subscription.id} has no first payment.`,
				fix: { text: "Check the setup with:", command: cli("doctor") },
			});
		await change(
			run,
			"Paying the first invoice",
			"POST",
			`/payment_intents/${intent.id}/confirm`,
			confirmBody(option, run.phone),
			true,
		);
		await waitForSucceeded(run, intent.id);
		await queuePaymentOutcome(run, clock, option.network, outcome);
	}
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

const waitForSucceeded = (run: Run, intentId: string): Promise<void> =>
	withSpinner(
		run.output,
		"Waiting for the payment to succeed",
		async () => {
			const deadline = Date.now() + triggerWait.timeoutMs;
			for (;;) {
				const current = await request<PaymentIntentStatus>(
					run.app,
					`/payment_intents/${intentId}`,
					{ method: "GET" },
					"Couldn't read the test payment",
				);
				if (current.status === "SUCCEEDED") return;
				if (current.status === "FAILED" || current.status === "CANCELED")
					throw new CliError({
						reason: "api_error",
						message: `Can't trigger ${run.event}. Test payment ${intentId} ended ${current.status}.`,
						rows: [["Needs", "a payment that succeeded"]],
						fix: { text: "Check the setup with:", command: cli("doctor") },
					});
				if (Date.now() >= deadline)
					throw new CliError({
						reason: "timeout",
						message: `Failed to see test payment ${intentId} succeed. It stayed ${current.status}.`,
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

const succeededPayment = async (
	run: Run,
	option: TriggerPaymentOption,
): Promise<Created> => {
	const intent = await confirmedPayment(run, option, "success");
	await waitForSucceeded(run, intent.id);
	return intent;
};

const refund = async (
	run: Run,
	option: TriggerPaymentOption,
): Promise<void> => {
	const intent = await succeededPayment(run, option);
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
	async (run: Run, option: TriggerPaymentOption): Promise<void> => {
		const { subscription: created } = await subscription(
			run,
			option,
			"success",
		);
		await change(
			run,
			label,
			method,
			`/subscriptions/${created.id}${path}`,
			body,
		);
	};

type FixtureRunner = (
	run: Run,
	resolveOption: () => Promise<TriggerPaymentOption>,
) => Promise<void>;

const FIXTURES = {
	"customer.created": async (run) => {
		await customer(run);
	},
	"customer.updated": async (run) => {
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
	"customer.deleted": async (run) => {
		const created = await customer(run);
		await change(
			run,
			"Deleting the customer",
			"DELETE",
			`/customers/${created.id}`,
			{},
		);
	},
	"product.created": async (run) => {
		await product(run);
	},
	"price.created": async (run, getOption) => {
		const option = await getOption();
		const item = await product(run);
		await create(run, "price", "/prices", {
			product_id: item.id,
			unit_amount: TEST_AMOUNT,
			currency: option.currency,
			type: "ONE_TIME",
		});
	},
	"payment_method.created": async (run, getOption) => {
		const option = await getOption();
		const owner = await customer(run);
		await create(
			run,
			"payment method",
			"/payment_methods",
			buildPaymentMethodBody(run, owner.id, option),
		);
	},
	"payment_intent.created": async (run, getOption) => {
		const option = await getOption();
		const owner = await customer(run);
		await paymentIntent(run, owner.id, option);
	},
	"payment_intent.canceled": async (run, getOption) => {
		const option = await getOption();
		const owner = await customer(run);
		const intent = await paymentIntent(run, owner.id, option);
		await change(
			run,
			"Cancelling the payment",
			"POST",
			`/payment_intents/${intent.id}/cancel`,
			{ cancellation_reason: "requested_by_customer" },
		);
	},
	"payment_intent.succeeded": async (run, getOption) => {
		await confirmedPayment(run, await getOption(), "success");
	},
	"payment_intent.failed": async (run, getOption) => {
		await confirmedPayment(run, await getOption(), "insufficient_funds");
	},
	"subscription.created": async (run, getOption) => {
		await subscription(run, await getOption(), "success");
	},
	"subscription.updated": async (run, getOption) =>
		subscriptionThen("Updating the subscription", "", "PUT", {
			metadata: { trigger: "subscription.updated" },
		})(run, await getOption()),
	"subscription.canceled": async (run, getOption) =>
		subscriptionThen("Cancelling the subscription", "/cancel", "POST", {
			cancel_at_period_end: false,
		})(run, await getOption()),
	"invoice.created": async (run, getOption) =>
		renew(run, await getOption(), "success"),
	"invoice.finalized": async (run, getOption) =>
		renew(run, await getOption(), "success"),
	"invoice.paid": async (run, getOption) =>
		renew(run, await getOption(), "success"),
	"invoice.payment_failed": async (run, getOption) =>
		renew(run, await getOption(), "insufficient_funds"),
	"refund.created": async (run, getOption) => refund(run, await getOption()),
	"refund.succeeded": async (run, getOption) => refund(run, await getOption()),
} satisfies Record<string, FixtureRunner>;

export type ApiTriggerEvent = keyof typeof FIXTURES;

// SAFETY: FIXTURES is a local literal whose keys define ApiTriggerEvent.
export const API_EVENTS = Object.keys(FIXTURES) as ApiTriggerEvent[];

export const isApiTriggerEvent = (value: string): value is ApiTriggerEvent =>
	Object.hasOwn(FIXTURES, value);

const latestEventId = async (
	app: DevApp,
	type: string,
): Promise<string | undefined> => {
	const page = await request<{ data: EventSummary[] }>(
		app,
		`/events?type=${type}&limit=1`,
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
	settings: TriggerSettings;
	currency: string | undefined;
	network: string | undefined;
	phone: string | undefined;
}): Promise<CommandResult> => {
	const { app, output, event, url, settings, currency, network, phone } = input;
	normalizeCurrencyOption(currency, cli("trigger", event));
	const after = await latestEventId(app, event);
	const run: Run = {
		app,
		output,
		event,
		url,
		testClockId: null,
		option: null,
		phone,
	};
	await FIXTURES[event](run, () =>
		requireOption(run, settings, currency, network),
	);
	const found = await withSpinner(
		output,
		`Waiting for ${event}`,
		() => waitForEvent(app, event, after),
		(summary) => `The app recorded ${event} ${summary.id}`,
	);
	if (output.mode.interactive && output.mode.stdout.tty) {
		if (found.object_id)
			output.rows([
				[
					"Object",
					plain(`${found.object_type ?? "record"} · ${found.object_id}`),
				],
			]);
		if (run.testClockId) output.rows([["Test clock", plain(run.testClockId)]]);
	} else output.receipt("Triggered", event);
	const eventJson: TriggerEventJson = {
		type: event,
		id: found.id,
		objectType: found.object_type ?? null,
		objectId: found.object_id ?? null,
		testClockId: run.testClockId,
	};
	if (run.option !== null) {
		eventJson.currency = run.option.currency;
		eventJson.network = run.option.network;
	}
	return {
		json: {
			event: eventJson,
			outcome: "accepted",
		},
		text: found.id,
	};
};
