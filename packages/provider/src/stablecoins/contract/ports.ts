import type { ProviderErrorContext, ProviderErrors } from "@senly/errors";
import type { Currency } from "@senly/shared";

import type { ChainFamily } from "./chain-family";
import type {
	Facts,
	ProviderFact,
	ProviderResult,
	StartResult,
	StoredFacts,
	StreamPosition,
	TransferFact,
} from "./facts";
import type { AttemptFlow, ProviderDescription } from "./network";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

export type NextAction =
	| { type: "approve_on_phone"; expiresAt: Date }
	| {
			type: "pay_with_reference";
			network: string;
			account: string;
			reference: string;
			amount: number;
			currency: string;
			expiresAt: Date;
	  }
	| {
			type: "send_transfer";
			network: string;
			assetId: string;
			recipient: string;
			amount: bigint;
			paymentUri: string | null;
			reference: string | null;
			expiresAt: Date;
	  };

export type NextActionBody = DistributiveOmit<NextAction, "expiresAt">;

export interface PrepareInput {
	reference: string;
	network: string;
	assetId: string;
	payer: string | null;
	expectedAmount: bigint;
	offset: bigint;
	entropy: Uint8Array;
}

export type PrepareResult =
	| {
			kind: "prepared";
			amount: bigint;
			account: string;
			matchKeys: readonly string[];
			nextAction: NextActionBody;
	  }
	| { kind: "refused"; code: string };

export interface SendInput {
	paymentIntentId: string;
	reference: string;
	idempotencyKey: string;
	network: string;
	assetId: string;
	payer: string;
	amount: bigint;
	now: Date;
}

export type SendResult = StartResult<{
	kind: "started";
	providerReference: string;
	providerFacts?: Facts;
}>;

export interface QueryInput {
	reference: string;
	network: string;
	providerReference: string | null;
	providerFacts?: unknown;
	events: readonly StoredFacts[];
	now: Date;
}

export type CollectQueryResult =
	| ProviderResult
	| {
			status: "confirmed_without_receipt";
			providerAccountId: string;
			description: string;
			raw: unknown;
	  };

export interface LookupInput {
	network: string;
	transaction: string;
	flow?: AttemptFlow;
	purpose: "hint" | "settle" | "refund" | "recheck";
	prior: { source: number; blockId: string } | null;
	events: readonly StoredFacts[];
	now: Date;
}

export type LookupResult =
	| { status: "final"; transfers: readonly TransferFact[] }
	| {
			status: "pending";
			transfers: readonly (TransferFact & { trust: "seen" })[];
	  }
	| { status: "failed"; providerCode: string }
	| { status: "not_found" };

export type RefundDestinationRefusal =
	| "invalid"
	| "checksum"
	| "zero_address"
	| "token_contract"
	| "receiving_account"
	| "look_alike";

export type RefundDestinationCheck =
	| { kind: "accepted"; address: string; matchesPayer: boolean }
	| { kind: "refused"; reason: RefundDestinationRefusal };

export interface RefundDestinationInput {
	network: string;
	destination: string;
	payer: string | null;
}

export interface CollectPort {
	normalizePayer: (network: string, value: string) => string | null;
	normalizeTransaction?: (network: string, value: string) => string | null;
	prepare: (input: PrepareInput) => PrepareResult;
	describePayment?: ChainFamily["describePayment"];
	send?: (input: SendInput, signal: AbortSignal) => Promise<SendResult>;
	query?: (
		input: QueryInput,
		signal: AbortSignal,
	) => Promise<CollectQueryResult>;
	lookup: (input: LookupInput, signal: AbortSignal) => Promise<LookupResult>;
	refundDestination?: (input: RefundDestinationInput) => RefundDestinationCheck;
}

export interface InboundRequest {
	route: string;
	method: "GET" | "POST";
	sourceIp: string | null;
	headers: Readonly<Record<string, string>>;
	query: Readonly<Record<string, string>>;
	body: Uint8Array;
}

export interface InboundResponse {
	status: number;
	headers: Readonly<Record<string, string>>;
	body: string;
}

export type InboundResult =
	| {
			kind: "accepted";
			eventId: string | null;
			providerCode: string | null;
			facts: readonly ProviderFact[];
			redactedBody: unknown;
			response?: InboundResponse;
	  }
	| {
			kind: "ignored";
			reason: "not_for_this_account" | "duplicate";
			response?: InboundResponse;
	  }
	| {
			kind: "unreadable";
			code: "BODY_NOT_JSON" | "BODY_SCHEMA_MISMATCH";
			detail: string;
			bodyBytes: number;
			bodySha256: string;
			response?: InboundResponse;
	  };

export interface InboundRoute {
	method: "GET" | "POST";
	path: string;
	network: string;
	handle: (
		request: InboundRequest,
		signal: AbortSignal,
	) => Promise<InboundResult>;
}

export interface InboundPort {
	readonly sourceIpHelpUrl?: string;
	readonly routes: Readonly<Record<string, InboundRoute>>;
	verify: (
		request: InboundRequest,
		signal: AbortSignal,
	) => Promise<"trusted" | "untrusted">;
}

export interface ObserveStream {
	id: string;
	network: string;
	activeEveryMs: number;
	idleEveryMs: number;
	historyMs: number | null;
}

export interface StreamHead {
	position: StreamPosition;
	headTime: Date;
	latestTime: Date | null;
}

export interface ScanInput {
	stream: string;
	after: StreamPosition;
	upTo: StreamPosition;
	now: Date;
	pending: readonly { receipt: string }[];
}

export interface ScanResult {
	facts: readonly ProviderFact[];
	dropped: readonly string[];
	next: StreamPosition;
	nextTime: Date | null;
}

export interface ObservePort {
	streams: () => readonly ObserveStream[];
	head: (stream: string, now: Date, signal: AbortSignal) => Promise<StreamHead>;
	scan: (input: ScanInput, signal: AbortSignal) => Promise<ScanResult>;
}

export interface RefundStartInput {
	reference: string;
	idempotencyKey: string;
	network: string;
	receipt: string;
	assetId: string;
	amount: bigint;
	payer: string | null;
}

export type RefundStartResult = StartResult<{
	kind: "started";
	providerRefundReference: string | null;
}>;

export interface RefundQueryInput {
	reference: string;
	network: string;
	providerRefundReference: string | null;
	events: readonly StoredFacts[];
}

export interface RefundPort {
	start: (
		input: RefundStartInput,
		signal: AbortSignal,
	) => Promise<RefundStartResult>;
	query: (
		input: RefundQueryInput,
		signal: AbortSignal,
	) => Promise<ProviderResult>;
}

export interface PayoutStartInput {
	reference: string;
	idempotencyKey: string;
	network: string;
	assetId: string;
	amount: bigint;
	recipient: string;
}

export type PayoutStartResult = StartResult<{
	kind: "started";
	providerPayoutReference: string | null;
}>;

export interface PayoutQueryInput {
	reference: string;
	network: string;
	providerPayoutReference: string | null;
	events: readonly StoredFacts[];
}

export interface PayoutPort {
	start: (
		input: PayoutStartInput,
		signal: AbortSignal,
	) => Promise<PayoutStartResult>;
	query: (
		input: PayoutQueryInput,
		signal: AbortSignal,
	) => Promise<ProviderResult>;
}

export interface BalanceRequestInput {
	reference: string;
	network: string;
	purpose: "collect" | "payout";
}

export type BalanceRequestResult = StartResult<{
	kind: "started";
	reference: string;
	providerReference: string;
}>;

export interface AccountBalanceReport {
	app: string;
	recorded_at: number;
	completed_at?: number;
	accounts: { name: string; currency: Currency; available: number }[];
}

export interface BalanceReports {
	network: string;
	apps: Readonly<Record<BalanceRequestInput["purpose"], string>>;
	latest: (
		purpose: BalanceRequestInput["purpose"],
	) => Promise<AccountBalanceReport | null>;
}

export interface BalancePort {
	accounts: (
		network: string,
	) => readonly { account: string; purpose: "collect" | "payout" }[];
	request: (
		input: BalanceRequestInput,
		signal: AbortSignal,
	) => Promise<BalanceRequestResult>;
}

export type { ProviderErrorContext, ProviderErrors };

export const PAYMENT_NETWORK_STALLED = "PAYMENT_NETWORK_STALLED";

export interface DoctorResult {
	id: string;
	status: "pass" | "warn" | "fail" | "inconclusive";
	code: string | null;
	latestBlockTime?: Date | null;
	holdSettlement?: boolean;
}

export interface NetworkCheckInput {
	network: string;
	doctor?: boolean;
}

export interface NetworkCheck {
	outcome: "passed" | "failed" | "inconclusive";
	code: string | null;
	results: readonly DoctorResult[];
	latestTime: Date | null;
	holdSettlement?: boolean;
}

export interface ProviderPorts {
	collect: CollectPort;
	inbound: InboundPort;
	observe: ObservePort;
	refund: RefundPort;
	payout: PayoutPort;
	balance: BalancePort;
}

export type ProviderPortName = keyof ProviderPorts;
export interface TestOutboundTransferInput {
	network: string;
	assetId: string;
	destination: string;
	amount: bigint;
	occurredAt: Date;
	status: "final" | "pending" | "reverted";
	transaction?: string;
}

export type TestOutboundTransferResult =
	| { ok: true; transaction: string; from: string }
	| { ok: false; problem: "network" | "asset" | "destination" | "transaction" };

export interface TestTransferPort {
	outbound: (input: TestOutboundTransferInput) => TestOutboundTransferResult;
}

export interface PaymentProviderAdapter<
	Id extends string = string,
> extends Partial<ProviderPorts> {
	readonly refundPolicy?: (input: {
		redis: ProviderCache;
		currency: Currency;
		requestedAmount: number;
		refundable: number;
		step: number;
		testClock: boolean;
	}) => Promise<void>;
	readonly payoutPolicy?: {
		normalize: (recipient: string) => string;
		preflight: (
			redis: ProviderCache,
			amount: number,
		) => Promise<{
			account: string;
			available: number;
			recorded_at: number;
		} | null>;
	};
	readonly balanceReports?: BalanceReports;
	readonly id: Id;
	describe: () => ProviderDescription;
	errors: ProviderErrors;
	check: (
		input: NetworkCheckInput,
		signal: AbortSignal,
	) => Promise<NetworkCheck>;
	x402Check?: (
		input: { network: string },
		signal: AbortSignal,
	) => Promise<X402NetworkCheck | null>;
	authorization?: AuthorizationPort;
	testTransfers?: TestTransferPort;
	readsRetried?: boolean;
}

export interface X402NetworkCheck {
	network: string;
	check: NetworkCheck;
}

export interface X402Requirements {
	scheme: "exact";
	network: string;
	amount: bigint;
	asset: string;
	payTo: string;
	maxTimeoutSeconds: number;
	extra: { name: string; version: string };
}

export interface X402RequirementsInput {
	network: string;
	assetId: string;
	amount: bigint;
}

export type X402RequirementsResult =
	| { kind: "required"; requirements: X402Requirements }
	| {
			kind: "refused";
			code:
				| "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE"
				| "INVALID_AMOUNT"
				| "PAYMENT_AMOUNT_EXCEEDS_LIMIT";
	  };

export interface Eip3009Authorization {
	from: string;
	to: string;
	value: string;
	validAfter: string;
	validBefore: string;
	nonce: string;
}

export interface X402ExactPayload {
	x402Version: number;
	accepted: {
		scheme: string;
		network: string;
		asset: string;
	};
	payload: {
		signature: string;
		authorization: Eip3009Authorization;
	};
}

export type X402InspectRefusal =
	| "X402_VERSION_UNSUPPORTED"
	| "X402_SCHEME_MISMATCH"
	| "X402_NETWORK_MISMATCH"
	| "X402_ASSET_MISMATCH"
	| "X402_RECIPIENT_MISMATCH"
	| "X402_AMOUNT_MISMATCH"
	| "X402_PAYER_INVALID"
	| "X402_NONCE_INVALID"
	| "X402_NOT_YET_VALID"
	| "X402_WINDOW_INVALID"
	| "X402_EXPIRED";

export type X402InspectResult =
	| {
			kind: "accepted";
			payer: string;
			nonce: string;
			validAfter: Date;
			validBefore: Date;
			matchKey: string;
	  }
	| { kind: "refused"; code: X402InspectRefusal };

export interface AuthorizationStateInput {
	network: string;
	assetId: string;
	payer: string;
	nonce: string;
}

export interface AuthorizationPort {
	requirements: (input: X402RequirementsInput) => X402RequirementsResult;
	inspect: (
		payload: X402ExactPayload,
		expected: X402Requirements,
		now: Date,
	) => X402InspectResult;
	used: (
		input: AuthorizationStateInput,
		signal: AbortSignal,
	) => Promise<boolean>;
}

export type AdapterWith<P extends ProviderPortName> = PaymentProviderAdapter & {
	readonly [K in P]-?: ProviderPorts[K];
};

interface ProviderCache {
	get<T>(key: string): Promise<T | null>;
}
