import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
	deriveIdempotencyKey,
	validateRelativePath,
} from "../security/credential-proxy";
import { requestHumanApproval } from "../security/elicitation-approver";
import {
	MONEY_RECORD_SCHEMA,
	prepareMutation,
	type MoneyRecordLookup,
} from "../security/money-impact";
import type {
	MonetaryAmount,
	MonetaryResolution,
	PolicyDecision,
} from "../security/policy-gate";
import type { SenlyMcpRuntime } from "./runtime";
import {
	type JsonToolResultFormatter,
	type ToolTextResult,
} from "./tool-results";

export interface GuardedRequestInput {
	readonly toolName: string;
	readonly method: string;
	readonly path: string;
	readonly query?: Readonly<Record<string, string | number | boolean>>;
	readonly body?: unknown;
	readonly dryRun: boolean;
	readonly declaredImpact?: MonetaryAmount;
	readonly idempotencyKey?: string;
}

export type GuardedRequester = (
	input: GuardedRequestInput,
) => Promise<ToolTextResult>;

const impactsOf = (money: MonetaryResolution): readonly MonetaryAmount[] =>
	money.kind === "known" ? money.impacts : [];

export const approvalUnavailableHint = (runtime: SenlyMcpRuntime): string =>
	runtime.sessionKind === "stateless-http"
		? "Human approval needs a channel back to the client: connect over stdio or a stateful HTTP session (--stateful)."
		: "The connected client does not support MCP elicitation, so no human could approve this action.";

/**
 * Sends one Senly API request through every guard: the path must stay
 * inside the base path, the server works out the money the request moves,
 * the policy decides, a human approves when the policy says so, and every
 * mutating request lands in the audit log, including blocked ones and ones
 * that fail on the network.
 */
export const createGuardedRequester = (
	server: McpServer,
	runtime: SenlyMcpRuntime,
	formatJsonToolResult: JsonToolResultFormatter,
): GuardedRequester => {
	const { credentialProxy, policyGate, auditLog } = runtime;

	const lookup: MoneyRecordLookup = async (path) => {
		if (credentialProxy === null) {
			return null;
		}
		try {
			const response = await credentialProxy.execute({ method: "GET", path });
			if (!response.ok) {
				return null;
			}
			const parsed = MONEY_RECORD_SCHEMA.safeParse(response.body);
			return parsed.success
				? {
						...parsed.data,
						supportsPayoutPrecondition:
							response.headers["senly-payout-precondition"] === "recipient-v1",
						supportsConfirmationPrecondition:
							response.headers["senly-confirmation-precondition"] ===
							"amount-currency-v1",
					}
				: null;
		} catch {
			return null;
		}
	};

	return async (original) => {
		// The caller can retain and mutate its arguments while lookup or approval is pending.
		const input = structuredClone(original);
		const method = input.method.toUpperCase();
		const mutating = method !== "GET";
		const mode = policyGate.getMode();

		if (credentialProxy === null) {
			return formatJsonToolResult(
				{
					error: `${input.toolName} requires a configured Senly API base URL (SENLY_URL or --base-url).`,
				},
				true,
			);
		}

		let path: string;
		try {
			path = validateRelativePath(input.path);
		} catch (error) {
			if (mutating) {
				auditLog.record({
					toolName: input.toolName,
					mode,
					policyStatus: "blocked_path",
					outcome: "blocked",
					httpMethod: method,
					summary: `Rejected path: ${error instanceof Error ? error.message : String(error)}`,
				});
			}
			return formatJsonToolResult(
				{ error: error instanceof Error ? error.message : String(error) },
				true,
			);
		}

		const outbound = {
			method,
			path,
			query: input.query,
			body: input.body,
			idempotencyKey: input.idempotencyKey,
		};
		// Retrying the original command must keep its key even if the record has changed.
		if (mutating) outbound.idempotencyKey ??= deriveIdempotencyKey(outbound);
		const privateTarget =
			/^\/(?:pay|customer_portal(?!\/sessions(?:\/|$))|checkout\/sessions\/public|payment_links\/public)\/[^/]+/i.test(
				decodeURIComponent(path),
			);
		const displayPath = privateTarget
			? "[REDACTED]"
			: runtime.redactor.redactText(path);
		const prepared = mutating
			? await prepareMutation({ method, path, body: input.body }, lookup)
			: undefined;
		const money: MonetaryResolution = prepared?.money ?? { kind: "none" };
		if (prepared) outbound.body = prepared.body;
		const decision: PolicyDecision = policyGate.evaluate({
			httpMethod: method,
			path: displayPath,
			dryRun: input.dryRun,
			money,
			declaredImpact: input.declaredImpact,
		});

		const preview = {
			origin: credentialProxy.getOriginSummary(),
			method,
			path: displayPath,
			query: input.query ?? null,
			body: outbound.body ?? null,
			refusal: prepared?.refusal,
			money,
		};

		if (
			prepared?.refusal &&
			(decision.allowedToExecute || decision.status === "approval_required")
		) {
			auditLog.record({
				toolName: input.toolName,
				mode,
				policyStatus: "approval_required",
				outcome: "blocked",
				httpMethod: method,
				path: displayPath,
				monetaryImpacts: impactsOf(money),
				summary: prepared.refusal,
			});
			return formatJsonToolResult(
				{
					policyDecision: {
						status: "approval_required",
						allowedToExecute: false,
						reason: prepared.refusal,
					},
					humanApproval: { status: "incomplete", reason: prepared.refusal },
				},
				true,
			);
		}
		let operatorNote: string | undefined;
		let approvedByHuman = false;

		if (!decision.allowedToExecute) {
			if (decision.status === "approval_required") {
				const approval = privateTarget
					? {
							status: "incomplete" as const,
							reason: "The target contains a private access token.",
							operatorNote: undefined,
						}
					: await requestHumanApproval(
							server,
							{
								target: credentialProxy.getRequestTarget(path, input.query),
								query: input.query,
								idempotencyKey: outbound.idempotencyKey,
								actionSummary: `${method} ${path}`,
								httpMethod: method,
								path,
								reason: decision.reason,
								impacts: decision.impacts ?? [],
								requestBodyJson:
									outbound.body === undefined
										? undefined
										: JSON.stringify(outbound.body),
							},
							runtime.redactor,
						);
				operatorNote = approval.operatorNote;
				if (approval.status !== "approved") {
					auditLog.record({
						toolName: input.toolName,
						mode,
						policyStatus: decision.status,
						outcome:
							approval.status === "declined" ? "declined_by_human" : "blocked",
						httpMethod: method,
						path: displayPath,
						monetaryImpacts: impactsOf(money),
						operatorNote,
						summary:
							approval.status === "incomplete"
								? (approval.reason ?? decision.reason)
								: decision.reason,
					});
					return formatJsonToolResult(
						{
							policyDecision: decision,
							humanApproval:
								approval.status === "unsupported"
									? {
											status: "unsupported",
											hint: approvalUnavailableHint(runtime),
										}
									: approval,
							preview: approval.status === "incomplete" ? undefined : preview,
						},
						true,
					);
				}
				approvedByHuman = true;
			} else {
				if (mutating) {
					auditLog.record({
						toolName: input.toolName,
						mode,
						policyStatus: decision.status,
						outcome: decision.status === "dry_run_only" ? "dry_run" : "blocked",
						httpMethod: method,
						path: displayPath,
						monetaryImpacts: impactsOf(money),
						summary: decision.reason,
					});
				}
				return formatJsonToolResult(
					{ policyDecision: decision, preview },
					decision.status !== "dry_run_only",
				);
			}
		}

		if (runtime.dailyBudget && mutating && money.kind === "known") {
			const reason = await runtime.dailyBudget.reserve(
				outbound.idempotencyKey ?? "",
				money.impacts,
			);
			if (reason !== null) {
				const blocked: PolicyDecision = {
					status: "blocked_budget",
					allowedToExecute: false,
					reason,
				};
				auditLog.record({
					toolName: input.toolName,
					mode,
					policyStatus: blocked.status,
					outcome: "blocked",
					httpMethod: method,
					path: displayPath,
					monetaryImpacts: money.impacts,
					operatorNote,
					summary: reason,
				});
				return formatJsonToolResult({ policyDecision: blocked }, true);
			}
		}

		try {
			const response = await credentialProxy.execute(outbound);
			if (mutating) {
				auditLog.record({
					toolName: input.toolName,
					mode,
					policyStatus: decision.status,
					outcome: !response.ok
						? "failed"
						: approvedByHuman
							? "approved_by_human"
							: "succeeded",
					httpMethod: method,
					path,
					monetaryImpacts: impactsOf(money),
					operatorNote,
					summary: `${method} ${path} -> HTTP ${response.status}`,
				});
			}
			return formatJsonToolResult(
				{
					policyDecision: decision,
					humanApproval: approvedByHuman
						? { status: "approved", operatorNote }
						: null,
					response,
				},
				!response.ok,
			);
		} catch (error) {
			if (mutating) {
				auditLog.record({
					toolName: input.toolName,
					mode,
					policyStatus: decision.status,
					outcome: "failed",
					httpMethod: method,
					path,
					monetaryImpacts: impactsOf(money),
					operatorNote,
					summary: error instanceof Error ? error.message : String(error),
				});
			}
			return formatJsonToolResult(
				{
					policyDecision: decision,
					error: error instanceof Error ? error.message : String(error),
				},
				true,
			);
		}
	};
};
