import type { AgentOrderStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { AgentOrderEvent } from "./agent_order.machine";
import { agentOrderMachine } from "./agent_order.machine";

export const agentOrderLifecycle = defineLifecycle<
	AgentOrderStatus,
	AgentOrderEvent
>({
	machine: agentOrderMachine,
	name: "agent order",
	subject: "an agent order",
});

export const transitionAgentOrder = agentOrderLifecycle.transition;

export const canTransitionAgentOrder = agentOrderLifecycle.can;
