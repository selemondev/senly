import { AgentIdentityStatus } from "@senly/shared";
import { setup } from "xstate";

export const agentIdentityMachine = setup({
	types: {} as { events: AgentIdentityEvent },
}).createMachine({
	id: "agent_identity",
	initial: AgentIdentityStatus.ACTIVE,
	states: {
		[AgentIdentityStatus.ACTIVE]: {
			on: {
				REVOKE: AgentIdentityStatus.REVOKED,
			},
		},
		[AgentIdentityStatus.REVOKED]: {
			on: {
				REACTIVATE: AgentIdentityStatus.ACTIVE,
			},
		},
	},
});

export type AgentIdentityEvent = { type: "REVOKE" } | { type: "REACTIVATE" };
