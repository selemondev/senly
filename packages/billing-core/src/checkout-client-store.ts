import type {
	CheckoutAttemptView,
	CheckoutPaymentOption,
	CheckoutTransport,
	MobileMoneyAttemptView,
	StablecoinAttemptView,
} from "./checkout-client";

export type CheckoutOptionsStatus = "loading" | "ready" | "error";

export type CheckoutClientSnapshot = {
	options: {
		status: CheckoutOptionsStatus;
		value: readonly CheckoutPaymentOption[];
	};
	currency: string | null;
	attempt: CheckoutAttemptView | null;
};

/** The store behind Checkout's `client` prop: payment options, the session currency and the polled attempt view. */
export interface CheckoutClient {
	readonly transport: CheckoutTransport;
	subscribe(listener: () => void): () => void;
	getSnapshot(): CheckoutClientSnapshot;
	switchCurrency(currency: string): Promise<void>;
	pollAttempt(): () => void;
	destroy(): void;
}

export type CreateCheckoutClientInput = {
	transport: CheckoutTransport;
	/** Payment options the server already returned for this session; Checkout renders them at once and skips the first fetch. */
	initialPaymentOptions?: {
		currency: string;
		options: readonly CheckoutPaymentOption[];
	};
};

export const CHECKOUT_POLL_FAST_MS = 3_000;
export const CHECKOUT_POLL_SLOW_MS = 10_000;
export const CHECKOUT_POLL_FAST_WINDOW_MS = 120_000;

function pageHidden(): boolean {
	return typeof document !== "undefined" && document.hidden;
}

type AttemptField =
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

export function createCheckoutClient({
	transport,
	initialPaymentOptions,
}: CreateCheckoutClientInput): CheckoutClient {
	const listeners = new Set<() => void>();
	const controllers = new Set<AbortController>();
	let snapshot: CheckoutClientSnapshot = initialPaymentOptions
		? {
				options: { status: "ready", value: initialPaymentOptions.options },
				currency: initialPaymentOptions.currency,
				attempt: null,
			}
		: {
				options: { status: "loading", value: [] },
				currency: null,
				attempt: null,
			};
	let destroyed = false;
	let pollStartedAt: number | null = null;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let polling = false;
	let pollActive = false;

	const update = (next: Partial<CheckoutClientSnapshot>) => {
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener();
	};

	const call = async <Result>(
		run: (signal: AbortSignal) => Promise<Result>,
	): Promise<Result> => {
		const controller = new AbortController();
		controllers.add(controller);
		try {
			return await run(controller.signal);
		} finally {
			controllers.delete(controller);
		}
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
		polling = true;
		const result = await call((signal) => transport.attempt(signal)).then(
			(view) => ({ view }),
			() => null,
		);
		polling = false;
		if (!pollActive) return;
		if (result?.view && pollStartedAt === null) pollStartedAt = Date.now();
		if (result && !destroyed && !sameAttempt(snapshot.attempt, result.view)) {
			update({ attempt: result.view });
		}
		schedulePoll();
	};

	const stopPolling = () => {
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

	if (!initialPaymentOptions)
		void call((signal) => transport.paymentOptions(signal)).then(
			(result) => {
				if (destroyed) return;
				update({
					options: { status: "ready", value: result.options },
					currency: result.currency,
				});
			},
			() => {
				if (destroyed) return;
				update({ options: { status: "error", value: [] } });
			},
		);

	return {
		transport,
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
			if (destroyed || currency === snapshot.currency) return;
			await call((signal) => transport.switchCurrency(currency, signal));
			if (!destroyed) update({ currency, attempt: null });
		},
		pollAttempt() {
			if (destroyed || pollActive) return stopPolling;
			pollActive = true;
			if (typeof document !== "undefined") {
				document.addEventListener("visibilitychange", onVisibilityChange);
			}
			void poll();
			return stopPolling;
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			stopPolling();
			for (const controller of controllers) controller.abort();
			controllers.clear();
			listeners.clear();
		},
	};
}
