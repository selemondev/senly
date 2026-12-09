import { AgentIdentityStatus } from "@senly/shared";
import { setup } from "xstate";

const REVOKED = "the agent identity is revoked through the API";
const REACTIVATED = "the revoked agent identity is reactivated through the API";

interface AgentIdentitySetupTypes {
	events?: AgentIdentityEvent;
}

const agentIdentitySetupTypes: AgentIdentitySetupTypes = {};

export const agentIdentityMachine = setup({
	types: agentIdentitySetupTypes,
}).createMachine({
	id: "agent_identity",
	initial: AgentIdentityStatus.ACTIVE,
	states: {
		[AgentIdentityStatus.ACTIVE]: {
			on: {
				REVOKE: {
					target: AgentIdentityStatus.REVOKED,
					description: REVOKED,
				},
			},
		},
		[AgentIdentityStatus.REVOKED]: {
			on: {
				REACTIVATE: {
					target: AgentIdentityStatus.ACTIVE,
					description: REACTIVATED,
				},
			},
		},
	},
});

export type AgentIdentityEvent = { type: "REVOKE" } | { type: "REACTIVATE" };
