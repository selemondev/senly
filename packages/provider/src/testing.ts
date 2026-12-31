import type {
	CheckoutExperience,
	CheckoutInput,
	CollectInput,
	Collection,
	PaymentAction,
	Receipt,
	SendInput,
	SendResult,
	TransferAction,
} from "./contract";
import { collectionRequest } from "./payments/operations";
import { verified } from "./payments/plans";
import type { ConnectedProvider, PaymentProvider } from "./provider";

type Started = Extract<SendResult, { type: "started" }>;
type SandboxInput = SendInput | CollectInput;

function sameSelection(a: SandboxInput, b: SandboxInput) {
	if (a.method !== undefined || b.method !== undefined)
		return a.method === b.method;
	return (
		a.channel.length === b.channel.length &&
		a.channel.every((id, i) => id === b.channel[i])
	);
}

export interface SandboxOptions {
	readonly nextAction: Exclude<PaymentAction, TransferAction>;
	readonly account: string;
}

/** Simulates one collection endpoint in memory without a payment network. */
export function createProviderSandbox({ nextAction, account }: SandboxOptions) {
	const requests = new Map<
		string,
		{ input: SandboxInput; result: Started; receipt?: Receipt }
	>();
	const keys = new Map<string, string>();
	const transactions = new Map<string, string>();
	let loseResponse = false;
	const collect: Collection<SandboxInput> = {
		async send(input, signal) {
			signal.throwIfAborted();
			const prior = requests.get(input.reference);
			if (prior || keys.has(input.idempotencyKey)) {
				if (
					!prior ||
					prior.input.idempotencyKey !== input.idempotencyKey ||
					!sameSelection(prior.input, input) ||
					prior.input.money.currency !== input.money.currency ||
					prior.input.money.amount !== input.money.amount ||
					prior.input.payer.phone !== input.payer.phone ||
					prior.input.payer.email !== input.payer.email ||
					prior.input.payer.address !== input.payer.address
				) {
					return { type: "refused", providerCode: "idempotency_conflict" };
				}
				return structuredClone(prior.result);
			}
			const result: Started = {
				type: "started",
				providerReference: `sandbox-${input.reference}`,
				nextAction,
			};
			requests.set(input.reference, structuredClone({ input, result }));
			keys.set(input.idempotencyKey, input.reference);
			if (loseResponse) {
				loseResponse = false;
				return { type: "outcome_unknown" };
			}
			return structuredClone(result);
		},
		async query(input, signal) {
			signal.throwIfAborted();
			const request = requests.get(input.reference);
			if (
				!request ||
				(input.providerReference !== null &&
					input.providerReference !== request.result.providerReference)
			)
				return { status: "not_found" };
			if (!request.receipt) return { status: "pending" };
			return {
				status: "succeeded",
				...structuredClone(request.receipt),
				reference: request.input.reference,
				providerReference: request.result.providerReference,
				channel: request.input.method ?? request.input.channel[0],
			};
		},
	};
	return {
		account,
		collect,
		loseNextResponse() {
			loseResponse = true;
		},
		confirm(reference: string, transactionId: string, occurredAt: Date) {
			const record = requests.get(reference);
			if (!record) throw new Error("Unknown sandbox payment.");
			if (!transactionId.trim() || !Number.isFinite(occurredAt.getTime()))
				throw new TypeError("Invalid sandbox receipt.");
			const prior = transactions.get(transactionId);
			if (
				(prior !== undefined && prior !== reference) ||
				(record.receipt && record.receipt.transactionId !== transactionId)
			)
				throw new Error("Conflicting sandbox receipt.");
			record.receipt ??= structuredClone({
				account,
				transactionId,
				occurredAt,
				money: record.input.money,
			});
			transactions.set(transactionId, reference);
		},
	};
}

type Confirmation = readonly string[] | void;

export interface ProviderScenario {
	readonly provider: ConnectedProvider;
	readonly input: SendInput | CheckoutInput;
	readonly expected: "started" | "outcome_unknown";
	readonly confirm: () => Promise<Confirmation> | Confirmation;
	readonly account: string;
	readonly transactionId: string;
}

/** Exercises a sandbox collection, confirmation and repeat lookup using the original reference. */
export async function testPaymentProvider(
	scenario: ProviderScenario,
	signal = new AbortController().signal,
) {
	const { provider, input, expected, confirm, account, transactionId } =
		scenario;
	if (provider.mode !== "test" || !provider.collect)
		throw new Error("Connect a test provider with collection enabled.");
	if (provider.account !== undefined && provider.account !== account)
		throw new Error("The test provider account does not match the scenario.");
	const { method, request } = collectionRequest(
		provider.methods,
		provider.checkout.experience,
		input,
	);
	const attempt = {
		reference: input.reference,
		money: { ...input.money },
		binding: {
			operation: "collect" as const,
			account,
			channel: request.channel,
			flow: method.flow,
		},
	};
	const start = await provider.collect.send(structuredClone(input), signal);
	if (start.type !== expected)
		throw new Error(`Expected ${expected}, received ${start.type}.`);
	let providerReference =
		start.type === "started" ? start.providerReference : null;
	const evidence = [
		...(start.type === "started" && start.evidence ? [start.evidence] : []),
		...((await confirm()) ?? []),
	];
	for (const phase of ["confirmation", "repeat lookup"]) {
		const result = await provider.collect.query(
			{
				reference: attempt.reference,
				providerReference,
				evidence: [...evidence],
			},
			signal,
		);
		if (
			result.status !== "succeeded" ||
			!verified(attempt, providerReference, result) ||
			result.transactionId !== transactionId
		) {
			throw new Error(`Payment ${phase} did not match the expected receipt.`);
		}
		providerReference = result.providerReference;
	}
}

export function simulator<Id extends string, E extends CheckoutExperience>(
	provider: PaymentProvider<Id, E>,
): PaymentProvider<Id, E> & { readonly testClockOnly: true } {
	const methods = Object.values(provider.methods);
	if (
		!methods.length ||
		methods.some(
			(method) => method.flow !== "PUSH_PROMPT" || !method.simulation,
		)
	)
		throw new TypeError("Select only channels with a prompt simulation.");
	const empty = Object.freeze({});
	return Object.freeze({
		id: provider.id,
		name: provider.name,
		version: provider.version,
		methods: provider.methods,
		checkout: provider.checkout,
		testClockOnly: true,
		config: empty,
		callbacks: empty,
		errorFor: provider.errorFor,
		paymentErrors: provider.paymentErrors,
		inspect: () => ({ missing: [] }),
		async connect(): Promise<never> {
			throw new TypeError("A simulator can run only on Senly test clocks.");
		},
	});
}
