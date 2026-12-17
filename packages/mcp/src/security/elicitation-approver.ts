import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { ApprovalImpact } from "./policy-gate";
import { SecretRedactor } from "./secret-redactor";

export interface HumanApprovalRequest {
	readonly actionSummary: string;
	readonly httpMethod: string;
	readonly path: string;
	readonly reason: string;
	/** The per-currency amounts the server worked out from the request. */
	readonly impacts: readonly ApprovalImpact[];
	/** The exact serialized body that runs if the human approves. */
	readonly requestBodyJson?: string;
	readonly target?: string;
	readonly query?: Readonly<Record<string, string | number | boolean>>;
	readonly idempotencyKey?: string;
}

export interface HumanApprovalResult {
	readonly status: "approved" | "declined" | "unsupported" | "incomplete";
	readonly reason?: string;
	readonly operatorNote?: string;
}

const MAXIMUM_BODY_PREVIEW = 2_000;
const MAXIMUM_PROMPT_LENGTH = 8_192;

const describeImpacts = (impacts: readonly ApprovalImpact[]): string =>
	impacts.length === 0
		? "Amount: could not be worked out from the request"
		: impacts
				.map(
					(impact) =>
						`Amount: ${impact.requestedMinorUnits} minor units of ${impact.currency} (cap: ${impact.capMinorUnits === null ? "none" : String(impact.capMinorUnits)})`,
				)
				.join("\n");

const incomplete = (reason: string): HumanApprovalResult => ({
	status: "incomplete",
	reason,
});
/**
 * Uses the official MCP SDK `elicitInput` form protocol to request interactive
 * human approval when a billing action exceeds a currency cap or lacks one.
 * The prompt shows the amounts the server worked out and the exact request
 * body, never an amount the agent declared. Returns `unsupported` when the
 * client cannot answer an elicitation.
 */
export const requestHumanApproval = async (
	server: McpServer,
	request: HumanApprovalRequest,
	redactor = new SecretRedactor(),
): Promise<HumanApprovalResult> => {
	const body = request.requestBodyJson;
	if (body !== undefined && body.length > MAXIMUM_BODY_PREVIEW) {
		return incomplete(
			"The body exceeds the 2,000 character approval limit. No partial preview was sent.",
		);
	}
	let parsed: unknown;
	try {
		parsed = body === undefined ? undefined : JSON.parse(body);
	} catch {
		return incomplete("The request body cannot be inspected as JSON.");
	}
	const terms = {
		target: request.target ?? request.path,
		query: request.query ?? null,
		idempotencyKey: request.idempotencyKey ?? null,
	};
	const review = { ...terms, body: parsed };
	const promptMessage = [
		`Senly MCP approval required: ${JSON.stringify(request.actionSummary)}`,
		`Endpoint: ${request.httpMethod.toUpperCase()} ${JSON.stringify(request.path)}`,
		`Request: ${JSON.stringify(terms)}`,
		describeImpacts(request.impacts),
		`Body: ${body ?? "none"}`,
		`Reason: ${request.reason}`,
	].join("\n");
	if (promptMessage.length > MAXIMUM_PROMPT_LENGTH)
		return incomplete(
			"The complete approval exceeds the display limit. No partial preview was sent.",
		);
	if (
		JSON.stringify(review) !== JSON.stringify(redactor.redactValue(review)) ||
		redactor.redactText(promptMessage) !== promptMessage
	) {
		return incomplete(
			"The request contains sensitive terms that cannot be shown safely.",
		);
	}
	const clientCapabilities = server.server.getClientCapabilities();
	if (clientCapabilities?.elicitation === undefined)
		return { status: "unsupported" };

	try {
		const elicitationResult = await server.server.elicitInput({
			mode: "form",
			message: promptMessage,
			requestedSchema: {
				type: "object",
				properties: {
					approved: {
						type: "boolean",
						title: "Approve this billing action",
						description:
							"Check to approve executing this exact request with the amounts and currencies shown above.",
					},
					note: {
						type: "string",
						title: "Operator note (optional)",
						description: "Recorded in the redacted Senly MCP audit log.",
					},
				},
				required: ["approved"],
			},
		});

		const parsedNote = z.string().safeParse(elicitationResult.content?.note);
		const operatorNote = parsedNote.success
			? parsedNote.data.trim() || undefined
			: undefined;

		if (
			elicitationResult.action === "accept" &&
			elicitationResult.content?.approved === true
		) {
			return { status: "approved", operatorNote };
		}

		return { status: "declined", operatorNote };
	} catch {
		return { status: "unsupported" };
	}
};
