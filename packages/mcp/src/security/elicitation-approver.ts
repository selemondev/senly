import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { ApprovalImpact } from "./policy-gate";

export interface HumanApprovalRequest {
	readonly actionSummary: string;
	readonly httpMethod: string;
	readonly path: string;
	readonly reason: string;
	/** The per-currency amounts the server worked out from the request. */
	readonly impacts: readonly ApprovalImpact[];
	/** The exact serialized body that runs if the human approves. */
	readonly requestBodyJson?: string;
}

export interface HumanApprovalResult {
	readonly status: "approved" | "declined" | "unsupported";
	readonly operatorNote?: string;
}

const MAXIMUM_BODY_PREVIEW = 2_000;

const describeImpacts = (impacts: readonly ApprovalImpact[]): string =>
	impacts.length === 0
		? "Amount: could not be worked out from the request"
		: impacts
				.map(
					(impact) =>
						`Amount: ${impact.requestedMinorUnits} minor units of ${impact.currency} (cap: ${impact.capMinorUnits === null ? "none" : String(impact.capMinorUnits)})`,
				)
				.join("\n");

const describeBody = (bodyJson: string | undefined): string => {
	if (bodyJson === undefined) {
		return "Body: none";
	}
	return `Body: ${bodyJson.length > MAXIMUM_BODY_PREVIEW ? `${bodyJson.slice(0, MAXIMUM_BODY_PREVIEW)}…` : bodyJson}`;
};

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
): Promise<HumanApprovalResult> => {
	const clientCapabilities = server.server.getClientCapabilities();
	if (clientCapabilities?.elicitation === undefined) {
		return { status: "unsupported" };
	}

	const promptMessage = [
		`Senly MCP approval required: ${request.actionSummary}`,
		`Endpoint: ${request.httpMethod.toUpperCase()} ${request.path}`,
		describeImpacts(request.impacts),
		describeBody(request.requestBodyJson),
		`Reason: ${request.reason}`,
	].join("\n");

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
