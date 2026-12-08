import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { MonetaryAmount } from "./policy-gate";

export interface HumanApprovalRequest {
	readonly actionSummary: string;
	readonly httpMethod: string;
	readonly path: string;
	readonly reason: string;
	readonly monetaryImpact?: MonetaryAmount;
}

export interface HumanApprovalResult {
	readonly status: "approved" | "declined" | "unsupported";
	readonly operatorNote?: string;
}

/**
 * Uses the official MCP SDK `elicitInput` form protocol to request interactive
 * human approval when a billing action exceeds a currency cap or lacks one.
 * Falls back cleanly to `unsupported` if the connected client does not
 * advertise elicitation support.
 */
export const requestHumanApproval = async (
	server: McpServer,
	request: HumanApprovalRequest,
): Promise<HumanApprovalResult> => {
	const clientCapabilities = server.server.getClientCapabilities();
	if (clientCapabilities?.elicitation === undefined) {
		return { status: "unsupported" };
	}

	const amountLine =
		request.monetaryImpact !== undefined
			? `Amount: ${request.monetaryImpact.amountMinorUnits} minor units (${request.monetaryImpact.currency.toUpperCase()})`
			: "Amount: unspecified";

	const promptMessage = [
		`Senly MCP approval required: ${request.actionSummary}`,
		`Endpoint: ${request.httpMethod.toUpperCase()} ${request.path}`,
		amountLine,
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
							"Check to approve executing this action with the exact amount and currency shown above.",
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

		const operatorNote =
			typeof elicitationResult.content?.note === "string"
				? elicitationResult.content.note.trim() || undefined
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
