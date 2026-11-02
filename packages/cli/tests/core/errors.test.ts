import type { AgentGuidance } from "@senly/core/errors";
import { describe, expect, it } from "vitest";

import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import { CliError, renderError } from "../../src/core/errors";

const RETRIES = ["same_request", "new_payment", "after_wait", "none"];
const BANNED = /customer to|ask the|tell the|check their/i;

const expectCompleteAgent = (agent: AgentGuidance, code: string) => {
	expect(RETRIES, code).toContain(agent.retry);
	expect(agent.needs_customer, code).toBe(false);
	expect(agent.instruction, code).toMatch(/^[A-Z].*\.$/);
	expect(agent.instruction, code).not.toMatch(/\b(you|your|we|our)\b/i);
	expect(agent.instruction, code).not.toMatch(BANNED);
	if (agent.retry === "after_wait") {
		expect(agent.wait_seconds, code).toBeGreaterThan(0);
		expect(Number.isInteger(agent.wait_seconds), code).toBe(true);
	} else {
		expect(agent, code).not.toHaveProperty("wait_seconds");
	}
};

describe("CLI error agent blocks", () => {
	it("gives every CLI error code a complete agent block", () => {
		const entries = Object.entries(CLI_ERROR_AGENT);
		expect(entries.length).toBeGreaterThan(60);
		for (const [code, agent] of entries) expectCompleteAgent(agent, code);
	});

	it("tells an agent to rerun with --yes when confirmation is missing", () => {
		expect(CLI_ERROR_AGENT.CONFIRM_REQUIRED).toEqual({
			retry: "none",
			needs_customer: false,
			instruction: "Run the same command again with --yes.",
		});
	});

	it("names DATABASE_URL when no database is configured", () => {
		expect(CLI_ERROR_AGENT.DATABASE_MISSING.retry).toBe("none");
		expect(CLI_ERROR_AGENT.DATABASE_MISSING.instruction).toContain(
			"DATABASE_URL",
		);
	});

	it("waits before retrying while the tunnel connects", () => {
		expect(CLI_ERROR_AGENT.TUNNEL_CONNECTING).toMatchObject({
			retry: "after_wait",
			wait_seconds: 5,
		});
	});

	it("takes the agent block for its code", () => {
		const error = new CliError({
			code: "CONFIRM_REQUIRED",
			message: "m",
			why: "w",
			fix: "f",
		});
		expect(error.agent).toBe(CLI_ERROR_AGENT.CONFIRM_REQUIRED);
	});

	it("keeps an agent block passed in", () => {
		const agent: AgentGuidance = {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction: "Wait 60 seconds, then send the same request again.",
		};
		const error = new CliError({
			code: "API_FAILED",
			message: "m",
			why: "w",
			fix: "f",
			agent,
		});
		expect(error.agent).toBe(agent);
	});
});

describe("renderError", () => {
	const error = new CliError({
		code: "CONFIRM_REQUIRED",
		message: "Not changing anything without confirmation",
		why: "There's no terminal to ask in and --yes wasn't passed.",
		fix: "npx @senly/cli migrate --yes",
	});

	it("includes the agent block in json", () => {
		expect(JSON.parse(renderError(error, { json: true }))).toEqual({
			ok: false,
			error: {
				code: "CONFIRM_REQUIRED",
				message: "Not changing anything without confirmation",
				why: "There's no terminal to ask in and --yes wasn't passed.",
				fix: "npx @senly/cli migrate --yes",
				agent: CLI_ERROR_AGENT.CONFIRM_REQUIRED,
			},
		});
	});

	it("leaves the agent instruction out of human output", () => {
		const text = renderError(error, { json: false });
		expect(text).toBe(
			"Not changing anything without confirmation\nThere's no terminal to ask in and --yes wasn't passed.\nfix: npx @senly/cli migrate --yes",
		);
		expect(text).not.toContain(CLI_ERROR_AGENT.CONFIRM_REQUIRED.instruction);
	});
});
