import {
	type CheckoutAttemptView,
	type CheckoutFetch,
	type CheckoutPaymentOption,
	CheckoutSessionCompleteError,
	type CheckoutSessionTotals,
	type CheckoutTokenKind,
	type CheckoutTransport,
	createHttpCheckoutTransport,
	isAbortError,
	type MobileMoneyAttemptView,
	type HostedAttemptView,
	type StablecoinAttemptView,
} from "./checkout-client";

export type CheckoutOptionsStatus = "loading" | "ready" | "error";

export type CheckoutClientSnapshot = {
	options: {
		status: CheckoutOptionsStatus;
		reason?: "complete";
		pending?: { label: string };
		value: readonly CheckoutPaymentOption[];
	};
	currency: string | null;
	totals: CheckoutSessionTotals | null;
	attempt: CheckoutAttemptView | null;
};

/** The store behind Checkout's `client` prop: payment options, the session currency, totals and the polled attempt view. */
export interface CheckoutClient {
	readonly transport: CheckoutTransport;
	subscribe(listener: () => void): () => void;
	getSnapshot(): CheckoutClientSnapshot;
	switchCurrency(currency: string): Promise<void>;
	pollAttempt(): () => void;
	destroy(): void;
}

export type CreateCheckoutClientInput = (
	| {
			apiURL: string;
			token: string;
			fetch?: CheckoutFetch;
			kind?: CheckoutTokenKind;
			transport?: CheckoutTransport;
	  }
	| {
			transport: CheckoutTransport;
			apiURL?: undefined;
			token?: undefined;
			fetch?: undefined;
			kind?: undefined;
	  }
) & {
	popups?: readonly {
		id: string;
		open(
			action: { type: "popup"; accessCode: string },
			signal: AbortSignal,
		): Promise<void>;
	}[];
	/** Payment options the server already returned for this session; Checkout renders them at once and skips the first fetch. */
	initialPaymentOptions?: {
		pending?: { label: string };
		currency: string;
		options: readonly CheckoutPaymentOption[];
		totals?: CheckoutSessionTotals;
	};
};

export const CHECKOUT_POLL_FAST_MS = 3_000;
export const CHECKOUT_POLL_SLOW_MS = 10_000;
export const CHECKOUT_POLL_FAST_WINDOW_MS = 120_000;

function pageHidden(): boolean {
	return typeof document !== "undefined" && document.hidden;
}

type AttemptField =
	| HostedAttemptView[keyof HostedAttemptView]
	| StablecoinAttemptView[keyof StablecoinAttemptView]
	| MobileMoneyAttemptView[keyof MobileMoneyAttemptView];

function sameAttempt(
	left: CheckoutAttemptView | null,
	right: CheckoutAttemptView | null,
): boolean {
	if (left === right) return true;
	if (!left || !right) return false;
	const leftFields: Readonly<Record<string, AttemptField>> = left;
	const rightFields: Readonly<Record<string, AttemptField>> = right;
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	for (const key of keys) {
		if (leftFields[key] !== rightFields[key]) return false;
	}
	return true;
}

function resolveTransport(input: CreateCheckoutClientInput): CheckoutTransport {
	if (input.transport) return input.transport;
	if (input.apiURL !== undefined && input.token !== undefined) {
		return createHttpCheckoutTransport({
			apiURL: input.apiURL,
			token: input.token,
			fetch: input.fetch,
			kind: input.kind,
		});
	}
	throw new Error(
		"createCheckoutClient requires either { apiURL, token } or { transport }.",
	);
}

export function createCheckoutClient(
	input: CreateCheckoutClientInput,
): CheckoutClient {
	const baseTransport = resolveTransport(input);
	const { initialPaymentOptions } = input;
	const listeners = new Set<() => void>();
	const controllers = new Set<AbortController>();
	let snapshot: CheckoutClientSnapshot = initialPaymentOptions
		? {
				options: {
					status: "ready",
					value: initialPaymentOptions.options,
					...(initialPaymentOptions.pending && {
						pending: initialPaymentOptions.pending,
					}),
				},
				currency: initialPaymentOptions.currency,
				totals: initialPaymentOptions.totals ?? null,
				attempt: null,
			}
		: {
				options: { status: "loading", value: [] },
				currency: null,
				totals: null,
				attempt: null,
			};
	let destroyed = false;
	let pollStartedAt: number | null = null;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let polling: AbortController | undefined;
	let pollActive = false;
	let currencyEpoch = 0;
	let currencySwitch: AbortController | undefined;

	const update = (next: Partial<CheckoutClientSnapshot>) => {
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener();
	};

	const runOwned = async <Result>(
		callerSignal: AbortSignal | undefined,
		run: (signal: AbortSignal) => Promise<Result>,
	): Promise<Result> => {
		const controller = new AbortController();
		if (destroyed) {
			controller.abort();
		} else if (callerSignal?.aborted) {
			controller.abort(callerSignal.reason);
		}
		const onCallerAbort = () => controller.abort(callerSignal?.reason);
		if (callerSignal && !callerSignal.aborted) {
			callerSignal.addEventListener("abort", onCallerAbort, { once: true });
		}
		controllers.add(controller);
		try {
			return await run(controller.signal);
		} finally {
			controllers.delete(controller);
			callerSignal?.removeEventListener("abort", onCallerAbort);
		}
	};

	const ownedTransport: CheckoutTransport = {
		paymentOptions: (signal) =>
			runOwned(signal, (owned) => baseTransport.paymentOptions(owned)),
		switchCurrency: (currency, signal) =>
			runOwned(signal, (owned) =>
				baseTransport.switchCurrency(currency, owned),
			),
		pay: (payInput, signal) =>
			runOwned(signal, async (owned) => {
				const result = await baseTransport.pay(payInput, owned);
				owned.throwIfAborted();
				const action = result.nextAction;
				if (action.type === "popup") {
					const popup = input.popups?.find(
						(client) => client.id === action.provider,
					);
					if (!popup)
						throw new Error("Missing checkout client for " + action.provider);
					await popup.open(
						{ type: "popup", accessCode: action.accessCode },
						owned,
					);
					return { nextAction: { type: "processing" as const } };
				}
				return result;
			}),
		attempt: (signal) =>
			runOwned(signal, (owned) => baseTransport.attempt(owned)),
		reportTransaction: (reportInput, signal) =>
			runOwned(signal, (owned) =>
				baseTransport.reportTransaction(reportInput, owned),
			),
	};

	const clearPollTimer = () => {
		clearTimeout(pollTimer);
		pollTimer = undefined;
	};

	const schedulePoll = () => {
		clearPollTimer();
		if (destroyed || !pollActive || pageHidden()) return;
		const elapsed = pollStartedAt === null ? 0 : Date.now() - pollStartedAt;
		pollTimer = setTimeout(
			() => {
				pollTimer = undefined;
				void poll();
			},
			elapsed < CHECKOUT_POLL_FAST_WINDOW_MS
				? CHECKOUT_POLL_FAST_MS
				: CHECKOUT_POLL_SLOW_MS,
		);
	};

	const poll = async () => {
		if (destroyed || !pollActive || polling || pageHidden()) return;
		const epoch = currencyEpoch;
		const controller = new AbortController();
		polling = controller;
		const result = await runOwned(controller.signal, (signal) =>
			baseTransport.attempt(signal),
		).then(
			(view) => ({ view }),
			() => null,
		);
		if (polling === controller) polling = undefined;
		if (controller.signal.aborted || epoch !== currencyEpoch) {
			if (pollActive && !destroyed && !polling) schedulePoll();
			return;
		}
		if (!pollActive) return;
		if (result?.view && pollStartedAt === null) pollStartedAt = Date.now();
		if (result && !destroyed && !sameAttempt(snapshot.attempt, result.view)) {
			update({ attempt: result.view });
		}
		schedulePoll();
	};

	const activePollers = new Set<symbol>();

	const stopPolling = () => {
		polling?.abort();
		polling = undefined;
		pollActive = false;
		pollStartedAt = null;
		clearPollTimer();
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", onVisibilityChange);
		}
	};

	const onVisibilityChange = () => {
		if (pageHidden()) clearPollTimer();
		else if (pollTimer === undefined) void poll();
	};

	if (!initialPaymentOptions) {
		const initialEpoch = currencyEpoch;
		void runOwned(undefined, (signal) =>
			baseTransport.paymentOptions(signal),
		).then(
			(result) => {
				if (destroyed) return;
				if (initialEpoch !== currencyEpoch) {
					update({
						options: {
							status: "ready",
							value: result.options,
							...(result.pending && { pending: result.pending }),
						},
					});
					return;
				}
				update({
					options: {
						status: "ready",
						value: result.options,
						...(result.pending && { pending: result.pending }),
					},
					currency: result.currency,
					totals: result.totals ?? null,
				});
			},
			(error) => {
				if (destroyed || isAbortError(error)) return;
				update({
					options:
						error instanceof CheckoutSessionCompleteError
							? { status: "error", value: [], reason: "complete" }
							: { status: "error", value: [] },
				});
			},
		);
	}

	return {
		transport: ownedTransport,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot() {
			return snapshot;
		},
		async switchCurrency(currency) {
			if (destroyed || (currency === snapshot.currency && !currencySwitch))
				return;
			const epoch = ++currencyEpoch;
			currencySwitch?.abort();
			const controller = new AbortController();
			currencySwitch = controller;
			let nextTotals: CheckoutSessionTotals | void;
			try {
				nextTotals = await runOwned(controller.signal, (signal) =>
					baseTransport.switchCurrency(currency, signal),
				);
			} catch (error) {
				if (!destroyed && epoch !== currencyEpoch && isAbortError(error))
					return;
				throw error;
			} finally {
				if (currencySwitch === controller) currencySwitch = undefined;
			}
			if (destroyed || epoch !== currencyEpoch) return;
			polling?.abort();
			polling = undefined;
			pollStartedAt = null;
			update({
				currency: nextTotals?.currency ?? currency,
				totals:
					nextTotals ??
					(snapshot.totals?.currency === currency ? snapshot.totals : null),
				attempt: null,
			});
			if (pollActive) schedulePoll();
		},
		pollAttempt() {
			if (destroyed) return () => {};
			const token = Symbol("pollAttempt");
			activePollers.add(token);
			if (!pollActive) {
				pollActive = true;
				if (typeof document !== "undefined") {
					document.addEventListener("visibilitychange", onVisibilityChange);
				}
				void poll();
			}
			return () => {
				if (!activePollers.delete(token)) return;
				if (activePollers.size === 0) stopPolling();
			};
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			currencySwitch?.abort();
			currencySwitch = undefined;
			activePollers.clear();
			stopPolling();
			for (const controller of controllers) controller.abort();
			controllers.clear();
			listeners.clear();
		},
	};
}
