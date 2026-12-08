export type McpExecutionMode = "read-only" | "dev" | "operate";

export interface MonetaryAmount {
	readonly amountMinorUnits: number;
	readonly currency: string;
}

export interface PolicyEvaluationInput {
	readonly httpMethod: string;
	readonly path: string;
	readonly dryRun: boolean;
	readonly monetaryImpact?: MonetaryAmount;
}

export type PolicyDecisionStatus =
	| "allowed"
	| "dry_run_only"
	| "blocked_read_only"
	| "approval_required";

export interface PolicyDecision {
	readonly status: PolicyDecisionStatus;
	readonly allowedToExecute: boolean;
	readonly reason: string;
	readonly requiredApprovalContext?: {
		readonly currency: string;
		readonly requestedMinorUnits: number;
		readonly capMinorUnits: number | null;
	};
}

export interface PolicyGateOptions {
	readonly mode: McpExecutionMode;
	/**
	 * Per-currency spend limits in integer minor units (e.g. `{ USD: 50000, KES: 500000 }`).
	 * Senly never converts currencies: a missing currency means not authorized for autonomous execution.
	 */
	readonly currencyCapsMinorUnits?: Readonly<Record<string, number>>;
}

const READ_ONLY_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class PolicyGate {
	private readonly mode: McpExecutionMode;
	private readonly currencyCapsMinorUnits: Readonly<Record<string, number>>;

	public constructor(options: PolicyGateOptions) {
		this.mode = options.mode;
		const normalizedCaps: Record<string, number> = {};
		for (const [currencyCode, capValue] of Object.entries(
			options.currencyCapsMinorUnits ?? {},
		)) {
			if (!Number.isInteger(capValue) || capValue < 0) {
				throw new Error(
					`Currency cap for ${currencyCode} must be a non-negative integer in minor units.`,
				);
			}
			normalizedCaps[currencyCode.toUpperCase()] = capValue;
		}
		this.currencyCapsMinorUnits = normalizedCaps;
	}

	public getMode(): McpExecutionMode {
		return this.mode;
	}

	public getCurrencyCaps(): Readonly<Record<string, number>> {
		return { ...this.currencyCapsMinorUnits };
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

		if (input.monetaryImpact !== undefined) {
			const { amountMinorUnits, currency } = input.monetaryImpact;
			if (!Number.isInteger(amountMinorUnits) || amountMinorUnits < 0) {
				return {
					status: "approval_required",
					allowedToExecute: false,
					reason:
						"Monetary amount must be a non-negative integer in minor units.",
				};
			}

			const normalizedCurrency = currency.toUpperCase();
			const capMinorUnits = this.currencyCapsMinorUnits[normalizedCurrency];

			if (capMinorUnits === undefined) {
				return {
					status: "approval_required",
					allowedToExecute: false,
					reason: `No autonomous spend cap is configured for currency ${normalizedCurrency}. Route this action to a human operator approval.`,
					requiredApprovalContext: {
						currency: normalizedCurrency,
						requestedMinorUnits: amountMinorUnits,
						capMinorUnits: null,
					},
				};
			}

			if (amountMinorUnits > capMinorUnits) {
				return {
					status: "approval_required",
					allowedToExecute: false,
					reason: `Requested amount (${amountMinorUnits} minor units of ${normalizedCurrency}) exceeds the autonomous policy cap (${capMinorUnits}). Route this action to operator_approvals.`,
					requiredApprovalContext: {
						currency: normalizedCurrency,
						requestedMinorUnits: amountMinorUnits,
						capMinorUnits,
					},
				};
			}
		}

		return {
			status: "allowed",
			allowedToExecute: true,
			reason: `Permitted under ${this.mode} execution mode.`,
		};
	}
}
