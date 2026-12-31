import type { ProviderErrors as PaymentErrorCatalog } from "@senly/errors";
import { isCurrency } from "@senly/shared";
import { getEnvVar } from "@senly/std-env";

import type {
	BoundCallback,
	CallbackHandlers,
	CallbackRelayPolicies,
	CallbackRoutes,
} from "./callbacks/routes";
import {
	defineCallback,
	providerCallbackRoutes,
	validateProviderKey,
} from "./callbacks/routes";
import type {
	EnvInput,
	ProviderConfig,
	ResolvedConfig,
} from "./configuration/fields";
import { ProviderConfigError, providerEnv } from "./configuration/fields";
import type {
	CheckoutExperience,
	CheckoutInput,
	CheckoutOptions,
	CollectInput,
	FinalTransfer,
	PayerResult,
	PaymentMethod,
	PaymentMethods,
	PayoutPort,
	PromptSimulation,
	ProviderMode,
	ProviderOperations,
	RequiredOperations,
	SendInput,
	TransferFact,
} from "./contract";
import type { ProviderErrors } from "./errors";
import { errorResolver } from "./errors";
import { digest } from "./payments/binding";
import type { MaintenancePorts } from "./payments/maintenance";
import { bindOperations } from "./payments/operations";
import type { ReconciliationPort } from "./payments/reconciliation";
import { isText } from "./validation";

export interface ProviderConnection {
	readonly readEnv?: (name: string) => string | undefined;
	readonly scope?: string;
	/** Absolute URL of the Senly handler, including its base path. */
	readonly baseURL: string;
	readonly mode: ProviderMode;
	/** Stable registration key used in callback URLs. Defaults to the provider ID. */
	readonly key?: string;
}

export interface ProviderInspection {
	readonly missing: readonly string[];
	readonly invalid?: readonly ProviderConfigError["invalidVariable"][];
}

export interface Provider<
	Connection extends Pick<ProviderConnection, "readEnv" | "mode"> =
		ProviderConnection,
	Runtime = unknown,
	Inspection extends ProviderInspection = ProviderInspection,
	Extra extends unknown[] = [],
> {
	readonly [
		field: `${string}${"Key" | "Secret" | "Token" | "Password" | "Credential"}`
	]: never;
	readonly id: string;
	readonly name: string;
	readonly config: ProviderConfig;
	inspect(
		readEnv?: ProviderConnection["readEnv"],
		mode?: ProviderMode,
		...extra: Extra
	): Inspection;
	connect(connection: Connection): Promise<Runtime>;
}

export interface ProviderContext<
	C extends EnvInput,
	R extends CallbackRoutes,
	Channel extends string = string,
> {
	readonly key: string;
	readonly mode: ProviderMode;
	readonly scope: string;
	/** Enabled channel IDs for this merchant, in selection order. */
	readonly channel: readonly Channel[];
	readonly checkout: CheckoutOptions;
	readonly config: ResolvedConfig<C>;
	readonly callbacks: { url(name: keyof R & string): string };
}

export type FundingRule = { readonly name: string; readonly maxAgeMs: number };
export type ProviderFunding = Readonly<
	Partial<Record<"refund" | "payout", FundingRule>>
>;

type EventNames<R extends CallbackRoutes> = {
	[K in keyof R]: "event" extends R[K]["type"] ? Exclude<K, ""> : never;
}[keyof R] &
	string;

interface ProviderRuntime<R extends CallbackRoutes = CallbackRoutes> {
	readonly funding?: "event" extends R[keyof R]["type"]
		? ProviderFunding
		: never;
	readonly relay?: CallbackRelayPolicies<R>;
	readonly account?: string;
	readonly maintenance?: "event" extends R[keyof R]["type"]
		? MaintenancePorts<EventNames<R>>
		: MaintenancePorts<never> & { balance?: never };
	readonly splitPayout?: PayoutPort["splitPayout"];
	readonly payoutRules?: PayoutPort["rules"];
	readonly reconciliation?: ReconciliationPort;
	verifyTransfer?(
		input: TransferFact,
		signal: AbortSignal,
	): Promise<FinalTransfer | null>;
	normalizeRecipient?(value: string): string | null;
	readonly payoutCurrencies?: PayoutPort["currencies"];
	preparePayer?(input: CollectInput): PayerResult;
	shutdown?(): void | Promise<void>;
}

type Adapter<
	M extends PaymentMethods,
	R extends CallbackRoutes,
> = ProviderRuntime<R> &
	RequiredOperations<M> &
	(keyof R extends never
		? { callbacks?: never }
		: { callbacks: CallbackHandlers<R> });

type SupportedConfirmation<M extends PaymentMethod> = {
	readonly confirmationCurrency?: NoInfer<M["currencies"][number]>;
};

type PeerRequirement = { readonly name: string; readonly range: string };

export interface ProviderDefinition<
	Id extends string,
	M extends PaymentMethods,
	C extends EnvInput,
	R extends CallbackRoutes,
> {
	readonly id: Id;
	readonly name: string;
	readonly version: 1;
	readonly methods: M & {
		readonly [K in keyof M]: SupportedConfirmation<M[K]>;
	};
	readonly config?: C;
	readonly peers?: readonly PeerRequirement[];
	receivingAccount?(config: ResolvedConfig<C>): string;
	readonly errors?: PaymentErrorCatalog | ProviderErrors<NoInfer<Id>>;
	readonly paymentErrors?: () => PaymentErrorCatalog;
	enabledCallbacks?(
		env: (name: string) => string | undefined,
	): readonly (keyof R & string)[];
	readonly callbacks?: R;
	/** Require HTTPS even when testing on localhost. */
	readonly requiresHttps?:
		| boolean
		| ((read: (name: string) => string | undefined) => boolean);
	create(
		context: ProviderContext<C, R, keyof M & string>,
	): Adapter<M, R> | Promise<Adapter<M, R>>;
}

export interface ConnectedProvider<
	E extends CheckoutExperience = CheckoutExperience,
>
	extends
		ProviderRuntime,
		ProviderOperations<E extends "provider" ? CheckoutInput : SendInput> {
	readonly id: string;
	readonly key: string;
	readonly mode: ProviderMode;
	readonly methods: PaymentMethods;
	readonly checkout: CheckoutOptions<E>;
	readonly callbacks: readonly BoundCallback[];
}

export interface PaymentProvider<
	Id extends string = string,
	E extends CheckoutExperience = CheckoutExperience,
> extends Provider<
	ProviderConnection,
	ConnectedProvider<E>,
	ProviderInspection & {
		readonly enabledCallbacks?: readonly string[];
	}
> {
	readonly id: Id;
	readonly version: 1;
	readonly methods: PaymentMethods;
	readonly checkout: CheckoutOptions<E>;
	readonly callbacks: CallbackRoutes;
	readonly requiresHttps?: boolean;
	readonly testClockOnly?: true;
	readonly peers?: readonly PeerRequirement[];
	receivingAccount?(
		readEnv: NonNullable<ProviderConnection["readEnv"]>,
		mode: ProviderMode,
	): string;
	readonly errorFor: ReturnType<typeof errorResolver>;
	readonly paymentErrors?: () => PaymentErrorCatalog;
}

export interface ProviderOptions<
	Channel extends string = string,
	E extends CheckoutExperience = CheckoutExperience,
> {
	/** Enable one or more payment channels. Omit to enable all compatible channels. */
	readonly channel?: Channel | readonly Channel[];
	/** Choose who displays the channel picker. Defaults to Senly. */
	readonly checkout?: CheckoutOptions<E>;
}

type CheckoutChannel<M extends PaymentMethods> = {
	[K in keyof M]: Extract<M[K]["flow"], "HOSTED" | "POPUP"> extends never
		? never
		: K;
}[keyof M] &
	string;

type ProviderCheckoutOptions<M extends PaymentMethods> = [
	CheckoutChannel<M>,
] extends [never]
	? never
	: ProviderOptions<CheckoutChannel<M>>;

export function definePaymentMethod<const M extends PaymentMethod>(
	method: M & SupportedConfirmation<M>,
): M {
	validatePaymentMethod(method);
	return method;
}

function simulationCodes(failures: PromptSimulation["failures"]) {
	const codes = Object.freeze({
		insufficient_funds: failures?.insufficient_funds,
		no_response: failures?.no_response,
		cancelled: failures?.cancelled,
		wrong_pin: failures?.wrong_pin,
	});
	if (!Object.values(codes).every(isText))
		throw new TypeError("Supply a provider code for each simulated failure.");
	return codes;
}

function promptSimulation(method: PaymentMethod): PromptSimulation | undefined {
	const simulation = method.simulation;
	if (simulation === undefined) return;
	const outcome = simulation?.outcome;
	if (method.flow !== "PUSH_PROMPT")
		throw new TypeError("Only phone prompts support simulation.");
	if (!(outcome instanceof Function))
		throw new TypeError("A simulated prompt needs an outcome function.");
	const { failures, transfer, refundStep } = simulation;
	const codes = simulationCodes(failures);
	const { refundFailures, payoutFailures } = simulation;
	const closedAccount = transfer?.closedAccount;
	const response =
		transfer === undefined
			? undefined
			: Object.freeze({
					accepted: transfer?.accepted,
					invalidAccount: transfer?.invalidAccount,
					invalidAmount: transfer?.invalidAmount,
					...(closedAccount !== undefined && { closedAccount }),
				});
	if (response && !Object.values(response).every(isText))
		throw new TypeError("Supply all simulated transfer response codes.");
	return Object.freeze({
		failures: codes,
		...(refundFailures !== undefined && {
			refundFailures: simulationCodes(refundFailures),
		}),
		...(payoutFailures !== undefined && {
			payoutFailures: simulationCodes(payoutFailures),
		}),
		...(refundStep && { refundStep: Object.freeze({ ...refundStep }) }),
		...(response && { transfer: response }),
		outcome(payer: string) {
			const result = outcome(payer);
			if (
				result !== "success" &&
				!(isText(result) && Object.hasOwn(codes, result))
			)
				throw new TypeError("Unknown simulated payment outcome.");
			return result;
		},
	});
}

function validatePaymentMethod(method: PaymentMethod) {
	if (
		!isText(method.name) ||
		!isText(method.type) ||
		(method.refundable !== undefined &&
			method.refundable !== true &&
			method.refundable !== false) ||
		(method.normalizePhone !== undefined &&
			(method.flow !== "PUSH_PROMPT" ||
				!(method.normalizePhone instanceof Function))) ||
		(method.decimals !== undefined &&
			(!Number.isInteger(method.decimals) ||
				method.decimals < 0 ||
				method.decimals > 38 ||
				method.flow !== "PAYER_TRANSFER")) ||
		[method.type, method.network, method.asset].some(
			(value) =>
				value !== undefined &&
				(!isText(value) || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value)),
		) ||
		!["PUSH_PROMPT", "HOSTED", "POPUP", "PAYER_TRANSFER"].includes(method.flow)
	) {
		throw new TypeError(
			"Expected a payment method name, type and supported flow.",
		);
	}
	if (
		!Array.isArray(method.currencies) ||
		!method.currencies.length ||
		!Array.from(method.currencies).every(
			(currency) => isText(currency) && isCurrency(currency),
		) ||
		new Set(method.currencies).size !== method.currencies.length
	) {
		throw new TypeError(
			"A payment method needs a unique list of supported currencies.",
		);
	}
	if (
		method.confirmationCurrency !== undefined &&
		(method.flow !== "PUSH_PROMPT" ||
			!method.currencies.includes(method.confirmationCurrency))
	)
		throw new TypeError(
			"Choose a confirmation currency supported by the phone prompt.",
		);
	validateAmountRules(method);
	return promptSimulation(method);
}

function validateAmountRules(method: PaymentMethod) {
	for (const [currency, value] of [
		...Object.entries(method.amountStep ?? {}),
		...Object.entries(method.simulation?.refundStep ?? {}),
		...Object.entries(method.minimumAmount ?? {}),
		...Object.entries(method.maximumAmount ?? {}),
	]) {
		if (
			!isCurrency(currency) ||
			!method.currencies.includes(currency) ||
			!Number.isSafeInteger(value) ||
			value < 1
		) {
			throw new TypeError(
				"Specify a positive minor-unit step, minimum or maximum for a supported currency.",
			);
		}
	}
	for (const currency of method.currencies) {
		const step = method.amountStep?.[currency] ?? 1;
		const minimum = method.minimumAmount?.[currency] ?? 1;
		const maximum = method.maximumAmount?.[currency] ?? Number.MAX_SAFE_INTEGER;
		if (maximum - (maximum % step) < minimum)
			throw new TypeError(
				"The payment limits must allow at least one amount on the currency step.",
			);
	}
}

function selectMethods(
	methods: PaymentMethods,
	channel: string | readonly string[],
): PaymentMethods {
	const selected = isText(channel) ? [channel] : channel;
	if (
		!Array.isArray(selected) ||
		!selected.length ||
		selected.length !== new Set(selected).size
	)
		throw new TypeError(
			"Select at least one channel and list each channel once.",
		);
	const active: Record<string, PaymentMethod> = Object.create(null);
	for (const id of selected) {
		validateProviderKey(id);
		const method = Object.hasOwn(methods, id) && methods[id];
		if (!method) throw new TypeError(`Unknown payment channel "${id}".`);
		const simulation = validatePaymentMethod(method);
		const { name, type, flow, currencies, network, asset, decimals } = method;
		active[id] = Object.freeze({
			...(flow === "PUSH_PROMPT"
				? {
						flow,
						...(simulation && { simulation }),
						...(method.confirmationCurrency && {
							confirmationCurrency: method.confirmationCurrency,
						}),
						...(method.normalizePhone && {
							normalizePhone: method.normalizePhone,
						}),
					}
				: flow === "PAYER_TRANSFER"
					? { flow, decimals }
					: { flow }),
			...(method.refundable !== undefined && { refundable: method.refundable }),
			...(method.minimumAmount && {
				minimumAmount: Object.freeze({ ...method.minimumAmount }),
			}),
			...(method.maximumAmount && {
				maximumAmount: Object.freeze({ ...method.maximumAmount }),
			}),
			...(method.amountStep && {
				amountStep: Object.freeze({ ...method.amountStep }),
			}),
			network,
			asset,
			name,
			type,
			currencies: Object.freeze([...currencies] as const),
		});
	}
	return Object.freeze(active);
}

function providerCheckoutMethods(methods: PaymentMethods, explicit: boolean) {
	const enabled: string[] = [];
	const flows = new Map<string, PaymentMethod["flow"]>();
	for (const [id, method] of Object.entries(methods)) {
		if (method.flow !== "HOSTED" && method.flow !== "POPUP") {
			if (explicit)
				throw new TypeError(
					`Channel "${id}" does not support provider checkout.`,
				);
			continue;
		}
		for (const currency of method.currencies) {
			const flow = flows.get(currency);
			if (flow && flow !== method.flow)
				throw new TypeError(
					`Choose either hosted or popup channels for ${currency}.`,
				);
			flows.set(currency, method.flow);
		}
		enabled.push(id);
	}
	if (!enabled.length)
		throw new TypeError(
			"Provider checkout requires a hosted or popup channel.",
		);
	return enabled.length === Object.keys(methods).length
		? methods
		: selectMethods(methods, enabled);
}

/** Defines a provider factory. Credentials are resolved only during inspection or connection. */
export function definePaymentProvider<
	const Id extends string,
	const M extends PaymentMethods,
	const C extends EnvInput = Record<never, never>,
	const R extends CallbackRoutes = Record<never, never>,
>(definition: ProviderDefinition<Id, M, C, R>) {
	const { id, name, version, requiresHttps = false } = definition;
	const needsHttps = (read: ProviderConnection["readEnv"] = getEnvVar) =>
		requiresHttps instanceof Function ? requiresHttps(read) : requiresHttps;
	validateProviderKey(id);
	if (version !== 1 || !isText(name))
		throw new TypeError("Expected a provider name and contract version 1.");
	const methods = selectMethods(
		definition.methods,
		Object.keys(definition.methods),
	);
	const paymentErrors =
		definition.errors && !("resolve" in definition.errors)
			? definition.errors
			: definition.paymentErrors?.();
	const errorFor = errorResolver(id, definition.errors ?? paymentErrors, name);
	if (
		paymentErrors?.providerId !== undefined &&
		paymentErrors.providerId !== id
	)
		throw new TypeError(
			"The payment error catalog belongs to another provider.",
		);
	const environment = providerEnv(definition.config);
	const { receivingAccount } = definition;
	const peers = definition.peers?.map(({ name, range }) =>
		Object.freeze({ name, range }),
	);
	const callbacks: CallbackRoutes = Object.freeze(
		Object.fromEntries(
			Object.entries(definition.callbacks ?? {}).map(([key, route]) => [
				key,
				Object.freeze(defineCallback(route)),
			]),
		),
	);
	if (
		Object.values(methods).some((method) => method.flow === "PUSH_PROMPT") &&
		!Object.values(callbacks).some((route) => route.type === "event")
	) {
		throw new TypeError("Phone prompts require a verified event callback.");
	}

	type Channel = keyof M & string;
	function configure(): PaymentProvider<Id, "default">;
	function configure(
		options: ProviderCheckoutOptions<M> & {
			checkout: CheckoutOptions<"provider">;
		},
	): PaymentProvider<Id, "provider">;
	function configure(
		options?: ProviderOptions<Channel, "default">,
	): PaymentProvider<Id, "default">;
	function configure(
		options: ProviderOptions<Channel, "default"> | ProviderCheckoutOptions<M>,
	): PaymentProvider<Id>;
	function configure(
		options: ProviderOptions<Channel> = {},
	): PaymentProvider<Id> {
		if ("methods" in options)
			throw new TypeError('Use "channel" to select payment channels.');
		const selected =
			options.channel !== undefined
				? selectMethods(methods, options.channel)
				: methods;
		const checkout = Object.freeze({
			experience:
				options.checkout === undefined
					? "default"
					: options.checkout?.experience,
		});
		if (checkout.experience !== "default" && checkout.experience !== "provider")
			throw new TypeError(
				'Expected checkout experience "default" or "provider".',
			);
		const active =
			checkout.experience === "provider"
				? providerCheckoutMethods(selected, options.channel !== undefined)
				: selected;
		// SAFETY: selectMethods accepts only the provider's declared keys.
		const channel = Object.freeze(Object.keys(active) as Channel[]);
		return Object.freeze({
			id,
			name,
			version,
			methods: active,
			checkout,
			config: environment.fields,
			...(peers && { peers: Object.freeze(peers) }),
			...(receivingAccount && {
				receivingAccount: (
					readEnv: NonNullable<ProviderConnection["readEnv"]>,
					mode: ProviderMode,
				) => receivingAccount(environment.read(readEnv, mode).resolve()),
			}),
			callbacks,
			get requiresHttps() {
				return needsHttps();
			},
			errorFor,
			...(paymentErrors && { paymentErrors: () => paymentErrors }),
			inspect(readEnv?: ProviderConnection["readEnv"], mode?: ProviderMode) {
				const settings = environment.read(readEnv, mode);
				const { missing } = settings;
				try {
					if (!missing.length) settings.resolve();
					const enabledCallbacks = definition.enabledCallbacks?.(
						readEnv ?? getEnvVar,
					);
					return enabledCallbacks ? { missing, enabledCallbacks } : { missing };
				} catch (error) {
					if (!(error instanceof ProviderConfigError)) throw error;
					return {
						missing,
						invalid: [error.invalidVariable],
						enabledCallbacks: [],
					};
				}
			},
			async connect({
				key = id,
				mode,
				scope,
				baseURL,
				readEnv,
			}: ProviderConnection) {
				if (mode !== "test" && mode !== "live")
					throw new TypeError("Expected test or live mode.");
				const routes = providerCallbackRoutes(
					callbacks,
					baseURL,
					key,
					mode,
					needsHttps(readEnv),
				);
				if (!routes)
					throw new TypeError(name + " requires an HTTPS callback URL.");
				const values = environment.read(readEnv, mode).resolve();
				const account = receivingAccount?.(values);
				const adapter = await definition.create({
					key,
					mode,
					scope: scope ?? digest("default", mode, null),
					channel,
					checkout,
					config: values,
					callbacks: { url: routes.url },
				});
				try {
					if (
						account !== undefined &&
						adapter.account !== undefined &&
						account !== adapter.account
					)
						throw new TypeError(
							"The receiving account differs from the connected account.",
						);
					const bound = routes.bind(
						adapter.callbacks ?? {},
						adapter.relay,
						definition.enabledCallbacks?.(readEnv ?? getEnvVar),
					);
					const operations = bindOperations(
						active,
						adapter,
						checkout.experience,
					);
					const { payout } = operations;
					return Object.freeze({
						id,
						key,
						mode,
						methods: active,
						checkout,
						callbacks: bound,
						verifyTransfer: adapter.verifyTransfer?.bind(adapter),
						reconciliation: adapter.reconciliation,
						account: account ?? adapter.account,
						maintenance: adapter.maintenance,
						funding:
							adapter.funding &&
							Object.freeze(
								Object.fromEntries(
									Object.entries(adapter.funding).map(([key, rule]) => [
										key,
										Object.freeze({ ...rule }),
									]),
								),
							),
						splitPayout: payout?.splitPayout,
						payoutRules: payout?.rules,
						normalizeRecipient: payout?.normalizeRecipient,
						payoutCurrencies: payout?.currencies,
						preparePayer: adapter.preparePayer?.bind(adapter),
						shutdown: adapter.shutdown?.bind(adapter),
						...operations,
					});
				} catch (error) {
					await adapter.shutdown?.();
					throw error;
				}
			},
		});
	}
	return configure;
}
