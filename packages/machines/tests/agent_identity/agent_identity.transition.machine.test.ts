import { ApiError } from "@senly/errors";
import { AgentIdentityStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionAgentIdentity,
	transitionAgentIdentity,
} from "../../src/agent_identity/agent_identity.transition.machine.js";

describe("transitionAgentIdentity", () => {
	it("revokes an active identity and reactivates a revoked one", () => {
		expect(
			transitionAgentIdentity(AgentIdentityStatus.ACTIVE, { type: "REVOKE" }),
		).toBe(AgentIdentityStatus.REVOKED);
		expect(
			transitionAgentIdentity(AgentIdentityStatus.REVOKED, {
				type: "REACTIVATE",
			}),
		).toBe(AgentIdentityStatus.ACTIVE);
	});

	it("refuses to revoke a revoked identity or reactivate an active one", () => {
		expect(
			canTransitionAgentIdentity(AgentIdentityStatus.REVOKED, {
				type: "REVOKE",
			}),
		).toBe(false);
		try {
			transitionAgentIdentity(AgentIdentityStatus.ACTIVE, {
				type: "REACTIVATE",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
		}
	});
});
