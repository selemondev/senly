import { AgentQuoteStatus } from "@senly/shared";
import { setup } from "xstate";

const ACCEPTED = "the agent places an order from the quote before it expires";
const EXPIRED =
	"the agent tries to place an order from the quote after it expires";

export const agentQuoteMachine = setup({
	types: {} as { events: AgentQuoteEvent },
}).createMachine({
	id: "agent_quote",
	initial: AgentQuoteStatus.OPEN,
	states: {
		[AgentQuoteStatus.OPEN]: {
			on: {
				ACCEPT: { target: AgentQuoteStatus.ACCEPTED, description: ACCEPTED },
				EXPIRE: { target: AgentQuoteStatus.EXPIRED, description: EXPIRED },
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
