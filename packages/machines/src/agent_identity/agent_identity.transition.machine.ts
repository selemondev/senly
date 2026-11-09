import type { AgentIdentityStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { AgentIdentityEvent } from "./agent_identity.machine";
import { agentIdentityMachine } from "./agent_identity.machine";

export const agentIdentityLifecycle = defineLifecycle<
	AgentIdentityStatus,
	AgentIdentityEvent
>({
	machine: agentIdentityMachine,
	name: "agent identity",
	subject: "an agent identity",
});

export const transitionAgentIdentity = agentIdentityLifecycle.transition;

export const canTransitionAgentIdentity = agentIdentityLifecycle.can;
