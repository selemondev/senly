import { AgentOrderStatus } from "@senly/shared";
import { setup } from "xstate";

export const agentOrderMachine = setup({
	types: {} as { events: AgentOrderEvent },
	guards: {
		quorumReached: ({ event }) =>
			event.type === "APPROVE" && event.quorumReached === true,
	},
}).createMachine({
	id: "agent_order",
	initial: AgentOrderStatus.REQUIRES_APPROVAL,
	states: {
		[AgentOrderStatus.REQUIRES_APPROVAL]: {
			on: {
				APPROVE: [
					{ target: AgentOrderStatus.APPROVED, guard: "quorumReached" },
					{ target: AgentOrderStatus.REQUIRES_APPROVAL },
				],
				REJECT: AgentOrderStatus.REJECTED,
				EXPIRE: AgentOrderStatus.EXPIRED,
			},
		},
		[AgentOrderStatus.APPROVED]: {
			on: {
				CREATE_CHECKOUT: AgentOrderStatus.CHECKOUT_CREATED,
				REJECT: AgentOrderStatus.REJECTED,
				EXPIRE: AgentOrderStatus.EXPIRED,
			},
		},
		[AgentOrderStatus.CHECKOUT_CREATED]: {
			on: {
				CREATE_CHECKOUT: AgentOrderStatus.CHECKOUT_CREATED,
				COMPLETE: AgentOrderStatus.COMPLETED,
			},
		},
		[AgentOrderStatus.COMPLETED]: {
			type: "final",
		},
		[AgentOrderStatus.REJECTED]: {
			type: "final",
		},
		[AgentOrderStatus.CANCELED]: {
			type: "final",
		},
		[AgentOrderStatus.EXPIRED]: {
			type: "final",
		},
	},
});

export type AgentOrderEvent =
	| { type: "APPROVE"; quorumReached?: boolean }
	| { type: "REJECT" }
	| { type: "EXPIRE" }
	| { type: "CREATE_CHECKOUT" }
	| { type: "COMPLETE" };
