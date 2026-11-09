import { AgentQuoteStatus } from "@senly/shared";
import { setup } from "xstate";

export const agentQuoteMachine = setup({
	types: {} as { events: AgentQuoteEvent },
}).createMachine({
	id: "agent_quote",
	initial: AgentQuoteStatus.OPEN,
	states: {
		[AgentQuoteStatus.OPEN]: {
			on: {
				ACCEPT: AgentQuoteStatus.ACCEPTED,
				EXPIRE: AgentQuoteStatus.EXPIRED,
			},
		},
		[AgentQuoteStatus.ACCEPTED]: {
			type: "final",
		},
		[AgentQuoteStatus.EXPIRED]: {
			type: "final",
		},
		[AgentQuoteStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type AgentQuoteEvent = { type: "ACCEPT" } | { type: "EXPIRE" };
