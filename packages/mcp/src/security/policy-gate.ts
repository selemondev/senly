export type McpExecutionMode = "read-only" | "dev" | "operate";

export interface MonetaryAmount {
	readonly amountMinorUnits: number;
	readonly currency: string;
}

/**
 * What a request moves, as the MCP server worked it out from the request
 * itself (never from what the agent claims):
 * - `none`: the request moves no money.
 * - `known`: the request moves these amounts, each in its own currency.
 * - `unknown`: the request may move money, but the amount or currency could
 *   not be worked out, so only a human may allow it.
 */
export type MonetaryResolution =
	| { readonly kind: "none" }
	| { readonly kind: "known"; readonly impacts: readonly MonetaryAmount[] }
	| { readonly kind: "unknown"; readonly reason: string };

export interface PolicyEvaluationInput {
	readonly httpMethod: string;
	readonly path: string;
	readonly dryRun: boolean;
	/** The money the request moves, worked out by the server. Omission requires review for mutations. */
	readonly money?: MonetaryResolution;
	/** The amount the agent says the request moves; only ever a cross-check. */
	readonly declaredImpact?: MonetaryAmount;
}

export type PolicyDecisionStatus =
	| "allowed"
	| "dry_run_only"
	| "blocked_read_only"
	| "blocked_mismatch"
	| "blocked_budget"
	| "approval_required";

export interface ApprovalImpact {
	readonly currency: string;
	readonly requestedMinorUnits: number;
	readonly capMinorUnits: number | null;
}

export interface PolicyDecision {
	readonly status: PolicyDecisionStatus;
	readonly allowedToExecute: boolean;
	readonly reason: string;
	/** Per-currency totals the request moves, when the server could work them out. */
	readonly impacts?: readonly ApprovalImpact[];
}

export interface PolicyGateOptions {
	readonly requireKnownImpact?: boolean;
	readonly mode: McpExecutionMode;
	/**
	 * Per-currency spend limits in integer minor units (e.g. `{ USD: 50000, KES: 500000 }`).
	 * Senly never converts currencies: a missing currency means not authorized for autonomous execution.
	 */
	readonly currencyCapsMinorUnits?: Readonly<Record<string, number>>;
}

const READ_ONLY_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const isValidAmount = (amount: number): boolean =>
	Number.isSafeInteger(amount) && amount >= 0;

/** Sums amounts per currency. Amounts in different currencies are never added together. */
export const totalPerCurrency = (
	impacts: readonly MonetaryAmount[],
): ReadonlyMap<string, number> | null => {
	const totals = new Map<string, number>();
	for (const impact of impacts) {
		const currency = impact.currency.trim().toUpperCase();
		if (
			!CURRENCY_CODE_PATTERN.test(currency) ||
			!isValidAmount(impact.amountMinorUnits)
		) {
			return null;
		}
		const next = (totals.get(currency) ?? 0) + impact.amountMinorUnits;
		if (!Number.isSafeInteger(next)) {
			return null;
		}
		totals.set(currency, next);
	}
	return totals;
};

export class PolicyGate {
	private readonly mode: McpExecutionMode;
	private readonly requireKnownImpact: boolean;
	private readonly currencyCapsMinorUnits: ReadonlyMap<string, number>;

	public constructor(options: PolicyGateOptions) {
		this.mode = options.mode;
		this.requireKnownImpact = options.requireKnownImpact === true;
		const normalizedCaps = new Map<string, number>();
		for (const [currencyCode, capValue] of Object.entries(
			options.currencyCapsMinorUnits ?? {},
		)) {
			const normalizedCurrency = currencyCode.trim().toUpperCase();
			if (!CURRENCY_CODE_PATTERN.test(normalizedCurrency)) {
				throw new Error(
					`Currency cap key '${currencyCode}' is not an ISO-4217 code.`,
				);
			}
			if (!isValidAmount(capValue)) {
				throw new Error(
					`Currency cap for ${currencyCode} must be a non-negative integer in minor units.`,
				);
			}
			normalizedCaps.set(normalizedCurrency, capValue);
		}
		this.currencyCapsMinorUnits = normalizedCaps;
	}

	public getMode(): McpExecutionMode {
		return this.mode;
	}

	public getCurrencyCaps(): Readonly<Record<string, number>> {
		return Object.fromEntries(this.currencyCapsMinorUnits);
	}

	public evaluate(input: PolicyEvaluationInput): PolicyDecision {
		const normalizedMethod = input.httpMethod.toUpperCase();
		if (READ_ONLY_HTTP_METHODS.has(normalizedMethod)) {
			return {
				status: "allowed",
				allowedToExecute: true,
				reason: "Read-only HTTP method is permitted in all execution modes.",
			};
		}

		if (input.dryRun) {
			return {
				status: "dry_run_only",
				allowedToExecute: false,
				reason:
					"Dry-run preview requested; no mutating request was transmitted to the Senly instance.",
			};
		}

		if (this.mode === "read-only") {
			return {
				status: "blocked_read_only",
				allowedToExecute: false,
				reason: `Mutating request ${normalizedMethod} ${input.path} is blocked because @senly/mcp is in read-only mode. Restart with --mode=dev or --mode=operate to allow mutations.`,
			};
		}

		const money: MonetaryResolution = input.money ?? {
			kind: "unknown",
			reason: "missing mutation classification",
		};

		if (
			this.requireKnownImpact &&
			(money.kind === "unknown" ||
				(money.kind === "known" && !totalPerCurrency(money.impacts)?.size))
		) {
			return {
				status: "blocked_budget",
				allowedToExecute: false,
				reason:
					"Daily budgets require a known monetary impact. Use a separate operator workflow.",
			};
		}
		if (money.kind === "unknown") {
			return {
				status: "approval_required",
				allowedToExecute: false,
				reason: `This request may move money, but the amount or currency could not be worked out from the request (${money.reason}). Route it to a human operator.`,
			};
		}

		if (money.kind === "none") {
			if (input.declaredImpact !== undefined) {
				return {
					status: "approval_required",
					allowedToExecute: false,
					reason:
						"A monetary impact was declared for a request whose amount the server cannot confirm. Route it to a human operator.",
				};
			}
			return {
				status: "allowed",
				allowedToExecute: true,
				reason: `Permitted under ${this.mode} execution mode.`,
			};
		}

		const totals = totalPerCurrency(money.impacts);
		if (totals === null || totals.size === 0) {
			return {
				status: "approval_required",
				allowedToExecute: false,
				reason:
					"The request carries an amount that is not a non-negative integer in minor units with an ISO-4217 currency. Route it to a human operator.",
			};
		}

		const impacts: ApprovalImpact[] = [...totals].map(
			([currency, requested]) => ({
				currency,
				requestedMinorUnits: requested,
				capMinorUnits: this.currencyCapsMinorUnits.get(currency) ?? null,
			}),
		);

		if (input.declaredImpact !== undefined) {
			const declaredCurrency = input.declaredImpact.currency
				.trim()
				.toUpperCase();
			const matches =
				totals.size === 1 &&
				totals.get(declaredCurrency) === input.declaredImpact.amountMinorUnits;
			if (!matches) {
				return {
					status: "blocked_mismatch",
					allowedToExecute: false,
					reason: `The declared monetary impact (${input.declaredImpact.amountMinorUnits} ${declaredCurrency}) does not match what the request moves (${impacts.map((impact) => `${impact.requestedMinorUnits} ${impact.currency}`).join(", ")}).`,
					impacts,
				};
			}
		}

		const uncapped = impacts.filter((impact) => impact.capMinorUnits === null);
		if (uncapped.length > 0) {
			return {
				status: "approval_required",
				allowedToExecute: false,
				reason: `No autonomous spend cap is configured for ${uncapped.map((impact) => impact.currency).join(", ")}. Route this action to a human operator.`,
				impacts,
			};
		}

		const exceeded = impacts.filter(
			(impact) =>
				impact.capMinorUnits !== null &&
				impact.requestedMinorUnits > impact.capMinorUnits,
		);
		if (exceeded.length > 0) {
			return {
				status: "approval_required",
				allowedToExecute: false,
				reason: `Requested amount exceeds the autonomous policy cap for ${exceeded.map((impact) => `${impact.currency} (${impact.requestedMinorUnits} > ${String(impact.capMinorUnits)})`).join(", ")}. Route this action to a human operator.`,
				impacts,
			};
		}

		return {
			status: "allowed",
			allowedToExecute: true,
			reason: `Permitted under ${this.mode} execution mode within the per-currency caps.`,
			impacts,
		};
	}
}
