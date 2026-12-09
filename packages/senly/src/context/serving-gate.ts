import {
	ApiError,
	SchemaMigratingError,
	SchemaVersionMismatchError,
	SenlyError,
} from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { createLogger } from "@senly/std-env";

import { errorResponse } from "@/core/api/error-response";
import {
	requestIdFor,
	withRequestIdHeader,
} from "@/core/api/middlewares/request-id";
import { realClock } from "@/core/context/clock";
import {
	LossyDecimalError,
	SchemaIncompleteError,
} from "@/core/context/schema-guard";
import { READINESS_RECENT_ATTEMPT_WINDOW_MS } from "@/core/payments/observe/thresholds";
import {
	accountsMatch,
	providerNetworkPinKey,
} from "@/core/providers/account-match";
import { readStoredMode, readStoredPins } from "@/core/providers/load";
import type { PaymentContext } from "@/core/types/context";

export type NotReadyReason = "schema_version_mismatch" | "migrating";

export type ReadinessBlocker =
	| NotReadyReason
	| "mode_guard"
	| "account_guard"
	| "inactive_provider"
	| "database_unavailable";

export type ReadinessCheck = () => Promise<readonly ReadinessBlocker[]>;

export type ServingState =
	| { status: "ready" }
	| { status: "intake" }
	| { status: "not_ready"; reason: NotReadyReason };

const INTAKE_RETRY_AFTER_SECONDS = 30;

export const evaluateReadinessBlockers = async (
	ctx: Pick<PaymentContext, "paymentRegistry" | "internalAdapter">,
): Promise<ReadinessBlocker[]> => {
	const activation = ctx.paymentRegistry.activation;
	if (!activation) return [];

	const blockers: ReadinessBlocker[] = [];
	try {
		let modeBlocked =
			(activation.storedMode !== null &&
				activation.mode !== "none" &&
				activation.mode !== activation.storedMode) ||
			activation.providers.some((provider) =>
				provider.networks.some((network) =>
					network.reasons.some(
						(reason) => reason.kind === "instance_mode_changed",
					),
				),
			);
		if (!modeBlocked && activation.mode !== "none") {
			const liveStoredMode = await readStoredMode(ctx.internalAdapter);
			if (liveStoredMode !== null && liveStoredMode !== activation.mode) {
				modeBlocked = true;
			}
		}
		if (modeBlocked) blockers.push("mode_guard");

		let accountDrift = activation.providers.some((provider) =>
			provider.networks.some((network) =>
				network.reasons.some(
					(reason) => reason.kind === "receiving_account_changed",
				),
			),
		);
		if (!accountDrift) {
			const livePins = await readStoredPins(ctx.internalAdapter);
			for (const provider of activation.providers) {
				for (const network of provider.networks) {
					if (network.state !== "active") continue;
					const key = providerNetworkPinKey(provider.adapterId, network.id);
					if (!Object.hasOwn(livePins, key)) continue;
					const pinned = livePins[key];
					const runningAccount = ctx.paymentRegistry.networkAccount(
						provider.adapterId,
						network.id,
					);
					if (
						pinned !== undefined &&
						runningAccount !== null &&
						!accountsMatch(pinned, runningAccount)
					) {
						accountDrift = true;
						break;
					}
				}
				if (accountDrift) break;
			}
		}
		if (accountDrift) blockers.push("account_guard");

		const inactiveNetworks = activation.providers.flatMap((provider) =>
			provider.networks.flatMap((network) =>
				network.state !== "active" && network.reasons.length > 0
					? [{ provider: provider.adapterId, network: network.id }]
					: [],
			),
		);
		if (inactiveNetworks.length > 0) {
			const since = new Date(
				realClock.now().getTime() - READINESS_RECENT_ATTEMPT_WINDOW_MS,
			);
			if (
				await ctx.internalAdapter.hasRecentProviderAttempts(
					inactiveNetworks,
					since,
				)
			) {
				blockers.push("inactive_provider");
			}
		}
	} catch {
		return ["database_unavailable"];
	}
	return blockers;
};

// STRUCTURAL: classifies arbitrary thrown start failures from catch blocks where TypeScript types caught values as unknown.
export const servingStateOfStartFailure = (
	error: unknown,
): ServingState | null => {
	if (error instanceof SchemaMigratingError) {
		return { status: "not_ready", reason: "migrating" };
	}
	if (
		error instanceof SchemaVersionMismatchError ||
		error instanceof SchemaIncompleteError
	) {
		return { status: "not_ready", reason: "schema_version_mismatch" };
	}
	return null;
};

export const notServingError = (
	reason: NotReadyReason | "intake",
): ApiError => {
	if (reason === "migrating") {
		return new ApiError(
			"Billing did not start: a senly migrate run on the database has not finished.",
			"SCHEMA_MIGRATING",
			503,
		);
	}
	if (reason === "schema_version_mismatch") {
		return new ApiError(
			"Billing is not serving: the database schema version is not the one this build needs.",
			"SCHEMA_VERSION_MISMATCH",
			503,
		);
	}
	const error = new ApiError(
		"Billing only stores M-PESA callbacks while senly migrate runs.",
		"SERVICE_UNAVAILABLE",
		503,
	);
	error.guidance = {
		action:
			"Send the request again after senly migrate finishes and the new build starts.",
		agent: {
			retry: "after_wait",
			wait_seconds: INTAKE_RETRY_AFTER_SECONDS,
			needs_customer: false,
			instruction: `Wait ${INTAKE_RETRY_AFTER_SECONDS} seconds, then send the same request again with the same Idempotency-Key.`,
		},
	};
	return error;
};

const readiness = (
	state: ServingState,
	blockers: readonly ReadinessBlocker[] = [],
) => {
	if (state.status === "ready") {
		if (blockers.length > 0) {
			return {
				status: 503,
				body: { status: "not_ready", reasons: [...blockers] },
			};
		}
		return { status: 200, body: { status: "ready" } };
	}
	if (state.status === "intake") {
		return { status: 200, body: { status: "intake" } };
	}
	return {
		status: 503,
		body: { status: "not_ready", reasons: [state.reason] },
	};
};

const isReadyRequest = (request: Request, basePath: string): boolean =>
	request.method === "GET" &&
	new URL(request.url).pathname === `${basePath.replace(/\/+$/, "")}/ready`;

const readinessResponse = (
	state: ServingState,
	requestId: string,
	blockers: readonly ReadinessBlocker[] = [],
) => {
	const { status, body } = readiness(state, blockers);
	return withRequestIdHeader(
		Response.json(body, {
			status,
			headers: { "Cache-Control": "no-store" },
		}),
		requestId,
	);
};

const refusalResponse = (error: ApiError, requestId: string): Response => {
	const refusal = errorResponse(error, requestId);
	return withRequestIdHeader(
		Response.json(refusal.body, {
			status: refusal.status,
			headers: refusal.headers,
		}),
		requestId,
	);
};

export const answerNotReady = (
	request: Request,
	basePath: string,
	reason: NotReadyReason,
): Response => {
	const requestId = requestIdFor(request);
	return isReadyRequest(request, basePath)
		? readinessResponse({ status: "not_ready", reason }, requestId)
		: refusalResponse(notServingError(reason), requestId);
};

export const answerUnlessServing = async (
	request: Request,
	basePath: string,
	state: ServingState,
	answerIntake: () => Promise<Response | null>,
	checkReadiness?: ReadinessCheck,
): Promise<Response | null> => {
	const requestId = requestIdFor(request);
	if (isReadyRequest(request, basePath)) {
		const blockers =
			state.status === "ready" && checkReadiness ? await checkReadiness() : [];
		return readinessResponse(state, requestId, blockers);
	}
	if (state.status === "ready") return null;
	if (state.status === "intake") {
		const answered = await answerIntake();
		if (answered) return answered;
	}
	return refusalResponse(
		notServingError(state.status === "intake" ? "intake" : state.reason),
		requestId,
	);
};

export interface SchemaAwareStart<T> {
	context: Promise<T>;
	contextUnlessRefused(): Promise<T | NotReadyReason>;
	stop(): void;
}

const terminal = createLogger({ level: "info" });

const RELEASED_MESSAGE =
	"The stored schema version matches this build; Senly finished starting.";

export const schemaHoldReport = (
	logger: Pick<PublicLogger, "logWarning" | "error" | "info">,
) => ({
	held: (refusal: Error) =>
		logger.logWarning(refusal.message, {
			domain: "runtime",
			action: "schema.start_refused",
			outcome: "degraded",
		}),
	recheckFailed: (error: Error) => {
		logger.error(error, {
			domain: "runtime",
			action: "schema.recheck_failed",
			outcome: "failed",
		});
		terminal.error(
			`Senly could not recheck the stored schema version: ${error.message}`,
		);
	},
	released: () => {
		logger.info(RELEASED_MESSAGE, {
			domain: "runtime",
			action: "schema.start_released",
			outcome: "success",
		});
		terminal.info(RELEASED_MESSAGE);
	},
});

const HOLD_LOG_INTERVAL_MS = 5 * 60_000;

export const startOnceSchemaServes = <
	T extends { close?: () => Promise<void> },
>(
	start: () => Promise<T>,
	recheckMs: number,
	report: {
		held(refusal: Error): void;
		recheckFailed(error: Error): void;
		released(): void;
	},
): SchemaAwareStart<T> => {
	let refused: NotReadyReason | null = null;
	let loggedAt: number | null = null;
	let stopped = false;
	let wake: (() => void) | null = null;
	const closedBeforeStart = () =>
		new SenlyError("Senly was closed before its start finished.");
	const afterOneTick = (): Promise<void> => {
		const { promise, resolve } = Promise.withResolvers<void>();
		wake = resolve;
		const timer = setInterval(resolve, recheckMs);
		timer.unref?.();
		return promise.finally(() => {
			clearInterval(timer);
			wake = null;
		});
	};
	const first = start();
	const context = (async () => {
		let attempt = first;
		for (;;) {
			try {
				const ctx = await attempt;
				if (stopped) {
					await ctx.close?.();
					throw closedBeforeStart();
				}
				if (refused !== null) report.released();
				refused = null;
				return ctx;
			} catch (error) {
				if (stopped) throw closedBeforeStart();
				const state = servingStateOfStartFailure(error);
				if (state?.status === "not_ready" && error instanceof Error) {
					refused = state.reason;
					const now = realClock.now().getTime();
					if (loggedAt === null || now - loggedAt >= HOLD_LOG_INTERVAL_MS) {
						loggedAt = now;
						report.held(error);
					}
				} else if (refused !== null && !(error instanceof LossyDecimalError)) {
					report.recheckFailed(
						error instanceof Error ? error : new Error(String(error)),
					);
				} else {
					throw error;
				}
				await afterOneTick();
				if (stopped) throw closedBeforeStart();
				attempt = start();
			}
		}
	})();
	return {
		context,
		contextUnlessRefused: async () => {
			if (refused === null) {
				await first.then(
					() => undefined,
					() => undefined,
				);
			}
			return refused ?? context;
		},
		stop: () => {
			stopped = true;
			wake?.();
		},
	};
};
