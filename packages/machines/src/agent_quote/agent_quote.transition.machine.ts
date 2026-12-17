import type { AgentQuoteStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { AgentQuoteEvent } from "./agent_quote.machine";
import { agentQuoteMachine } from "./agent_quote.machine";

export const agentQuoteLifecycle = defineLifecycle<
	AgentQuoteStatus,
	AgentQuoteEvent
>({
	machine: agentQuoteMachine,
	name: "agent quote",
	subject: "an agent quote",
});

export const transitionAgentQuote = agentQuoteLifecycle.transition;

export const canTransitionAgentQuote = agentQuoteLifecycle.can;
