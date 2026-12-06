/** True when `error` is an `AbortError` from `Error`, `DOMException`, or a cross-realm rejection. */
export function isAbortError(
	error: unknown,
): error is { readonly name: "AbortError" } {
	if (error === null || error === undefined) return false;
	if (error instanceof Error) return error.name === "AbortError";
	if (
		globalThis.DOMException !== undefined &&
		error instanceof globalThis.DOMException
	) {
		return error.name === "AbortError";
	}
	const candidate: object = Object(error);
	return (
		candidate === error &&
		"name" in candidate &&
		candidate.name === "AbortError"
	);
}

export type CheckoutOptionType = "mobile_money" | "stablecoin";

export type StablecoinAssetOption = {
	symbol: string;
	assetId: string;
	decimals: number;
};

export type StablecoinNetworkOption = {
	id: string;
	family: string;
	chainId: string;
	name: string;
	feeAsset: string;
	explorerName: string;
	explorerTxUrl: string;
	expectedWaitSeconds: number;
	paymentUriVerified: boolean;
	assets: readonly StablecoinAssetOption[];
	walletConnectProjectId: string | null;
};

export type MobileMoneyNetworkOption = {
	id: string;
	name: string;
	payWithReference: boolean;
};

export type CheckoutPaymentOption =
	| {
			type: "mobile_money";
			currency: string;
			networks: readonly MobileMoneyNetworkOption[];
	  }
	| {
			type: "stablecoin";
			currency: string;
			networks: readonly StablecoinNetworkOption[];
	  };

export type CheckoutSessionLineItemSummary = {
	priceId?: string | null;
	description: string;
	quantity: number;
	unitAmount: number | null;
	amount: number;
	discountAmount?: number;
	taxAmount?: number;
};

export type CheckoutSessionTotals = {
	currency: string;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
	lineItems?: readonly CheckoutSessionLineItemSummary[];
};

export type CheckoutPaymentChannel = "prompt" | "paybill" | "wallet" | "manual";

export type CheckoutPaymentSelection =
	| { type: "mobile_money"; network: string; channel: "prompt"; phone: string }
	| { type: "mobile_money"; network: string; channel: "paybill" }
	| {
			type: "stablecoin";
			network: string;
			asset: string;
			channel: "wallet" | "manual";
	  }
	| { id: string };

export type StablecoinAttemptStage =
	| "awaiting_transfer"
	| "partially_paid"
	| "detected"
	| "confirming"
	| "succeeded"
	| "failed"
	| "expired"
	| "under_review";

export type StablecoinAttemptView = {
	type: "stablecoin";
	id: string;
	stage: StablecoinAttemptStage;
	network: string;
	asset: string;
	amount: string;
	remaining: string;
	decimals: number;
	address: string;
	paymentUri: string | null;
	expiresAt: string;
	serverTime: string;
	txId: string | null;
	networkDelayed: boolean;
};

export type MobileMoneyAttemptStage =
	| "awaiting_approval"
	| "succeeded"
	| "failed"
	| "expired";

export type PayWithReferenceView = {
	account: string;
	reference: string;
	amount: number;
	currency: string;
	expiresAt: string;
	serverTime: string;
};

export type MobileMoneyAttemptView = {
	type: "mobile_money";
	id: string;
	stage: MobileMoneyAttemptStage;
	network: string;
	reference: string | null;
	payWithReference: PayWithReferenceView | null;
	/** When the server stops waiting for approval, while `stage` is `awaiting_approval`. */
	expiresAt: string | null;
	/** Server time of this view, to correct the countdown for clock drift. */
	serverTime: string | null;
};

export type CheckoutAttemptView =
	| StablecoinAttemptView
	| MobileMoneyAttemptView;

export type CheckoutNextAction =
	| { type: "approve_on_phone" }
	| { type: "pay_with_reference"; attempt: MobileMoneyAttemptView }
	| { type: "send_transfer"; attempt: StablecoinAttemptView }
	| { type: "complete" };

export type CheckoutPayResult = {
	nextAction: CheckoutNextAction;
};

export type CheckoutPayInput = {
	selection: CheckoutPaymentSelection;
	idempotencyKey: string;
	customer?: { email: string; firstName: string; lastName: string };
};

export interface CheckoutTransport {
	paymentOptions(signal: AbortSignal): Promise<{
		currency: string;
		options: readonly CheckoutPaymentOption[];
		totals?: CheckoutSessionTotals;
	}>;
	switchCurrency(
		currency: string,
		signal: AbortSignal,
	): Promise<CheckoutSessionTotals | void>;
	pay(input: CheckoutPayInput, signal: AbortSignal): Promise<CheckoutPayResult>;
	attempt(signal: AbortSignal): Promise<CheckoutAttemptView | null>;
	reportTransaction(
		input: { attemptId: string; txId: string },
		signal: AbortSignal,
	): Promise<void>;
}

export type CheckoutFetch = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export type CheckoutTokenKind = "checkout" | "pay";

export type CreateHttpCheckoutTransportInput = {
	apiURL: string;
	token: string;
	fetch?: CheckoutFetch;
	kind?: CheckoutTokenKind;
};

type WireMobileMoneyNetwork = {
	id?: string;
	name?: string;
	pay_with_reference?: boolean;
	payWithReference?: boolean;
};

type WireStablecoinAsset = {
	symbol?: string;
	asset_id?: string;
	assetId?: string;
	decimals?: number;
};

type WireStablecoinNetwork = {
	id?: string;
	family?: string;
	chain_id?: string;
	chainId?: string;
	name?: string;
	fee_asset?: string;
	feeAsset?: string;
	explorer_name?: string;
	explorerName?: string;
	explorer_tx_url?: string;
	explorerTxUrl?: string;
	expected_wait_seconds?: number;
	expectedWaitSeconds?: number;
	payment_uri_verified?: boolean;
	paymentUriVerified?: boolean;
	assets?: WireStablecoinAsset[];
	wallet_connect_project_id?: string | null;
	walletConnectProjectId?: string | null;
};

type WirePaymentOption =
	| {
			type: "mobile_money";
			currency?: string;
			networks?: WireMobileMoneyNetwork[];
	  }
	| {
			type: "stablecoin";
			currency?: string;
			networks?: WireStablecoinNetwork[];
	  };

type WireLineItem = {
	price_id?: string | null;
	description?: string;
	quantity?: number;
	unit_amount?: number | null;
	unitAmount?: number | null;
	amount?: number;
	discount_amount?: number;
	discountAmount?: number;
	tax_amount?: number;
	taxAmount?: number;
};

type WireTotalsBody = {
	currency?: string;
	amount_subtotal?: number;
	amount_discount?: number;
	amount_tax?: number;
	amount_total?: number;
	amount_due?: number;
	line_items?: WireLineItem[];
};

type WirePaymentOptionsBody = WireTotalsBody & {
	options?: WirePaymentOption[];
};

type WirePayWithReference = {
	account?: string;
	reference?: string;
	amount?: number;
	currency?: string;
	expires_at?: string;
	server_time?: string;
};

type WireAttempt = {
	type?: string;
	id?: string;
	stage?: string;
	network?: string;
	reference?: string | null;
	pay_with_reference?: WirePayWithReference | null;
	asset?: string;
	amount?: string;
	remaining?: string;
	decimals?: number;
	address?: string;
	payment_uri?: string | null;
	paymentUri?: string | null;
	expires_at?: string | null;
	expiresAt?: string | null;
	server_time?: string;
	serverTime?: string;
	tx_id?: string | null;
	txId?: string | null;
	network_delayed?: boolean;
	networkDelayed?: boolean;
};

type WireAttemptEnvelope = WireAttempt & {
	attempt?: WireAttempt | null;
	payment_attempt?: WireAttempt | null;
	status?: string;
	checkout_session_status?: string;
};

type WireErrorEnvelope = {
	error?: {
		message?: string;
		code?: string;
	};
};

type WirePayPaymentMethod =
	| { type: "mobile_money"; network: string; phone?: string }
	| { type: "stablecoin"; network: string; asset: string }
	| { id: string };

type WirePayPayload = {
	selection: CheckoutPaymentSelection;
	payment_method?: WirePayPaymentMethod;
	phone_number?: string;
	customer?: CheckoutPayInput["customer"];
};

const MOBILE_STAGES = new Map<string, MobileMoneyAttemptStage>([
	["awaiting_approval", "awaiting_approval"],
	["succeeded", "succeeded"],
	["failed", "failed"],
	["expired", "expired"],
]);

const STABLECOIN_STAGES = new Map<string, StablecoinAttemptStage>([
	["awaiting_transfer", "awaiting_transfer"],
	["partially_paid", "partially_paid"],
	["detected", "detected"],
	["confirming", "confirming"],
	["succeeded", "succeeded"],
	["failed", "failed"],
	["expired", "expired"],
	["under_review", "under_review"],
]);

function parsePaymentOption(
	raw: WirePaymentOption,
): CheckoutPaymentOption | null {
	const currency = raw.currency;
	if (!currency) return null;

	if (raw.type === "mobile_money") {
		const networks: MobileMoneyNetworkOption[] = [];
		for (const entry of raw.networks ?? []) {
			if (entry.id && entry.name) {
				networks.push({
					id: entry.id,
					name: entry.name,
					payWithReference:
						entry.pay_with_reference ?? entry.payWithReference ?? false,
				});
			}
		}
		return { type: "mobile_money", currency, networks };
	}

	if (raw.type === "stablecoin") {
		const networks: StablecoinNetworkOption[] = [];
		for (const entry of raw.networks ?? []) {
			if (!entry.id || !entry.name) continue;
			const assets: StablecoinAssetOption[] = [];
			for (const asset of entry.assets ?? []) {
				const assetId = asset.asset_id ?? asset.assetId;
				if (asset.symbol && assetId && asset.decimals !== undefined) {
					assets.push({
						symbol: asset.symbol,
						assetId,
						decimals: asset.decimals,
					});
				}
			}
			networks.push({
				id: entry.id,
				family: entry.family ?? "",
				chainId: entry.chain_id ?? entry.chainId ?? entry.id,
				name: entry.name,
				feeAsset: entry.fee_asset ?? entry.feeAsset ?? "",
				explorerName: entry.explorer_name ?? entry.explorerName ?? "",
				explorerTxUrl: entry.explorer_tx_url ?? entry.explorerTxUrl ?? "",
				expectedWaitSeconds:
					entry.expected_wait_seconds ?? entry.expectedWaitSeconds ?? 30,
				paymentUriVerified:
					entry.payment_uri_verified ?? entry.paymentUriVerified ?? false,
				assets,
				walletConnectProjectId:
					entry.wallet_connect_project_id ??
					entry.walletConnectProjectId ??
					null,
			});
		}
		return { type: "stablecoin", currency, networks };
	}

	return null;
}

function parseTotals(raw: WireTotalsBody): CheckoutSessionTotals | undefined {
	const currency = raw.currency;
	const total = raw.amount_total ?? raw.amount_due;
	if (!currency || total === undefined || !Number.isFinite(total)) {
		return undefined;
	}
	const totals: CheckoutSessionTotals = {
		currency,
		subtotal: raw.amount_subtotal ?? total,
		discount: raw.amount_discount ?? 0,
		tax: raw.amount_tax ?? 0,
		total,
	};
	if (Array.isArray(raw.line_items)) {
		const lineItems: CheckoutSessionLineItemSummary[] = [];
		for (const entry of raw.line_items) {
			if (
				!entry.description ||
				entry.quantity === undefined ||
				entry.amount === undefined
			) {
				continue;
			}
			lineItems.push({
				priceId: entry.price_id ?? null,
				description: entry.description,
				quantity: entry.quantity,
				unitAmount: entry.unit_amount ?? entry.unitAmount ?? null,
				amount: entry.amount,
				discountAmount: entry.discount_amount ?? entry.discountAmount ?? 0,
				taxAmount: entry.tax_amount ?? entry.taxAmount ?? 0,
			});
		}
		totals.lineItems = lineItems;
	}
	return totals;
}

function parsePayWithReference(
	raw: WirePayWithReference | null | undefined,
): PayWithReferenceView | null {
	if (
		!raw?.account ||
		!raw.reference ||
		raw.amount === undefined ||
		!raw.currency ||
		!raw.expires_at ||
		!raw.server_time
	) {
		return null;
	}
	return {
		account: raw.account,
		reference: raw.reference,
		amount: raw.amount,
		currency: raw.currency,
		expiresAt: raw.expires_at,
		serverTime: raw.server_time,
	};
}

function parseAttemptView(
	record: WireAttempt | null | undefined,
): CheckoutAttemptView | null {
	if (!record || !record.id || !record.network || !record.stage) return null;

	if (record.type === "mobile_money") {
		const stage = MOBILE_STAGES.get(record.stage);
		if (!stage) return null;
		return {
			type: "mobile_money",
			id: record.id,
			stage,
			network: record.network,
			reference: record.reference ?? null,
			payWithReference: parsePayWithReference(record.pay_with_reference),
			expiresAt: record.expires_at ?? record.expiresAt ?? null,
			serverTime: record.server_time ?? record.serverTime ?? null,
		};
	}

	if (record.type === "stablecoin") {
		const stage = STABLECOIN_STAGES.get(record.stage);
		const expiresAt = record.expires_at ?? record.expiresAt;
		const serverTime = record.server_time ?? record.serverTime;
		if (
			!stage ||
			!record.asset ||
			!record.amount ||
			!record.remaining ||
			record.decimals === undefined ||
			!record.address ||
			!expiresAt ||
			!serverTime
		) {
			return null;
		}
		return {
			type: "stablecoin",
			id: record.id,
			stage,
			network: record.network,
			asset: record.asset,
			amount: record.amount,
			remaining: record.remaining,
			decimals: record.decimals,
			address: record.address,
			paymentUri: record.payment_uri ?? record.paymentUri ?? null,
			expiresAt,
			serverTime,
			txId: record.tx_id ?? record.txId ?? null,
			networkDelayed: record.network_delayed ?? record.networkDelayed ?? false,
		};
	}

	return null;
}

async function readErrorMessage(response: Response): Promise<string> {
	try {
		// SAFETY: error responses from Senly follow the standard error envelope; optional chaining guards malformed bodies.
		const data = (await response.json()) as WireErrorEnvelope | null;
		return (
			data?.error?.message ?? data?.error?.code ?? `HTTP ${response.status}`
		);
	} catch {
		return `HTTP ${response.status}`;
	}
}

export function createHttpCheckoutTransport({
	apiURL,
	token,
	fetch: fetchFn = globalThis.fetch.bind(globalThis),
	kind,
}: CreateHttpCheckoutTransportInput): CheckoutTransport {
	const resolvedKind: CheckoutTokenKind =
		kind ?? (token.startsWith("pay_") ? "pay" : "checkout");
	const base = apiURL.replace(/\/+$/, "");
	const encodedToken = encodeURIComponent(token);
	const prefix =
		resolvedKind === "pay"
			? `${base}/pay/${encodedToken}`
			: `${base}/checkout/sessions/public/${encodedToken}`;

	let lastEtag: string | null = null;
	let lastAttempt: CheckoutAttemptView | null = null;

	return {
		async paymentOptions(signal) {
			const response = await fetchFn(`${prefix}/payment_options`, {
				method: "GET",
				credentials: "omit",
				signal,
			});
			if (!response.ok) {
				throw new Error(await readErrorMessage(response));
			}
			// SAFETY: payment_options responds with WirePaymentOptionsBody; parsePaymentOption and parseTotals validate every field.
			const body = (await response.json()) as WirePaymentOptionsBody | null;
			const currency = body?.currency ?? "";
			const options = (body?.options ?? [])
				.map(parsePaymentOption)
				.filter((item): item is CheckoutPaymentOption => item !== null);
			const totals = body ? parseTotals(body) : undefined;
			return totals ? { currency, options, totals } : { currency, options };
		},

		async switchCurrency(currency, signal) {
			const response = await fetchFn(`${prefix}/currency`, {
				method: "POST",
				credentials: "omit",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ currency }),
				signal,
			});
			if (!response.ok) {
				throw new Error(await readErrorMessage(response));
			}
			lastEtag = null;
			lastAttempt = null;
			// SAFETY: currency switch may return an empty body or updated session totals; parseTotals validates required fields.
			const body = (await response
				.json()
				.catch(() => null)) as WireTotalsBody | null;
			return body ? parseTotals(body) : undefined;
		},

		async pay(input, signal) {
			const url = resolvedKind === "pay" ? prefix : `${prefix}/pay`;
			const payload: WirePayPayload = {
				selection: input.selection,
			};
			if ("id" in input.selection) {
				payload.payment_method = { id: input.selection.id };
			} else if (input.selection.type === "mobile_money") {
				if (input.selection.channel === "prompt") {
					payload.phone_number = input.selection.phone;
				}
				if (resolvedKind === "pay") {
					payload.payment_method =
						input.selection.channel === "prompt"
							? {
									type: "mobile_money",
									network: input.selection.network,
									phone: input.selection.phone,
								}
							: { type: "mobile_money", network: input.selection.network };
				}
			} else if (resolvedKind === "pay") {
				payload.payment_method = {
					type: "stablecoin",
					network: input.selection.network,
					asset: input.selection.asset,
				};
			}
			if (input.customer) {
				payload.customer = input.customer;
			}
			const response = await fetchFn(url, {
				method: "POST",
				credentials: "omit",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": input.idempotencyKey,
				},
				body: JSON.stringify(payload),
				signal,
			});
			if (!response.ok) {
				throw new Error(await readErrorMessage(response));
			}
			lastEtag = null;
			// SAFETY: pay responds with WireAttemptEnvelope; parseAttemptView validates required attempt fields.
			const body = (await response
				.json()
				.catch(() => null)) as WireAttemptEnvelope | null;
			if (
				body?.status === "not_required" &&
				body?.checkout_session_status === "COMPLETE"
			) {
				lastAttempt = null;
				return { nextAction: { type: "complete" } };
			}
			const attempt = parseAttemptView(
				body?.attempt ?? body?.payment_attempt ?? null,
			);
			lastAttempt = attempt;
			if ("type" in input.selection && input.selection.type === "stablecoin") {
				if (attempt?.type === "stablecoin") {
					return { nextAction: { type: "send_transfer", attempt } };
				}
				throw new Error("Checkout pay did not return a stablecoin attempt.");
			}
			if (attempt?.type === "stablecoin") {
				return { nextAction: { type: "send_transfer", attempt } };
			}
			if (attempt?.type === "mobile_money" && attempt.payWithReference) {
				return { nextAction: { type: "pay_with_reference", attempt } };
			}
			return { nextAction: { type: "approve_on_phone" } };
		},

		async attempt(signal) {
			const headers: Record<string, string> = {};
			if (lastEtag) headers["If-None-Match"] = lastEtag;
			const response = await fetchFn(`${prefix}/attempt`, {
				method: "GET",
				credentials: "omit",
				headers,
				signal,
			});
			if (response.status === 304) {
				const etag = response.headers.get("etag");
				if (etag) lastEtag = etag;
				return lastAttempt;
			}
			if (!response.ok) {
				throw new Error(await readErrorMessage(response));
			}
			const etag = response.headers.get("etag");
			if (etag) lastEtag = etag;
			// SAFETY: attempt responds with WireAttemptEnvelope; parseAttemptView validates required attempt fields.
			const body = (await response.json()) as WireAttemptEnvelope | null;
			const view = parseAttemptView(
				body?.attempt ?? body?.payment_attempt ?? body,
			);
			lastAttempt = view;
			return view;
		},

		async reportTransaction(input, signal) {
			const response = await fetchFn(`${prefix}/attempt/report_transaction`, {
				method: "POST",
				credentials: "omit",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					attempt_id: input.attemptId,
					tx_id: input.txId,
				}),
				signal,
			});
			if (!response.ok) {
				throw new Error(await readErrorMessage(response));
			}
		},
	};
}
