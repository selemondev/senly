import { AgentOrderStatus } from "@senly/shared";
import { setup } from "xstate";

const APPROVED =
	"a human approval brings the approval count up to the required number";
const APPROVAL_RECORDED =
	"a human approval is recorded while the order still needs more approvals";
const REJECTED = "a human reviewer rejects the order with a reason";
const EXPIRED =
	"an approve, reject or checkout request arrives after the approval window closes";
const CANCELED =
	"the merchant cancels the order before the buyer pays, which expires its open checkout session";
const CHECKOUT_CREATED =
	"the agent opens a checkout session and payment intent for the order";
const CHECKOUT_REPLACED =
	"the agent replaces an expired checkout session whose payment intent was canceled";
const COMPLETED =
	"M-PESA confirms the payment for the order's checkout session";

interface AgentOrderSetupTypes {
	events?: AgentOrderEvent;
}

const agentOrderSetupTypes: AgentOrderSetupTypes = {};

export const agentOrderMachine = setup({
	types: agentOrderSetupTypes,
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
					{
						target: AgentOrderStatus.APPROVED,
						guard: "quorumReached",
						description: APPROVED,
					},
					{
						target: AgentOrderStatus.REQUIRES_APPROVAL,
						description: APPROVAL_RECORDED,
					},
				],
				REJECT: { target: AgentOrderStatus.REJECTED, description: REJECTED },
				EXPIRE: { target: AgentOrderStatus.EXPIRED, description: EXPIRED },
			},
		},
		[AgentOrderStatus.APPROVED]: {
			on: {
				CREATE_CHECKOUT: {
					target: AgentOrderStatus.CHECKOUT_CREATED,
					description: CHECKOUT_CREATED,
				},
				REJECT: { target: AgentOrderStatus.REJECTED, description: REJECTED },
				CANCEL: { target: AgentOrderStatus.CANCELED, description: CANCELED },
				EXPIRE: { target: AgentOrderStatus.EXPIRED, description: EXPIRED },
			},
		},
		[AgentOrderStatus.CHECKOUT_CREATED]: {
			on: {
				CREATE_CHECKOUT: {
					target: AgentOrderStatus.CHECKOUT_CREATED,
					description: CHECKOUT_REPLACED,
				},
				COMPLETE: {
					target: AgentOrderStatus.COMPLETED,
					description: COMPLETED,
				},
				CANCEL: { target: AgentOrderStatus.CANCELED, description: CANCELED },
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
	| { type: "CANCEL" }
	| { type: "EXPIRE" }
	| { type: "CREATE_CHECKOUT" }
	| { type: "COMPLETE" };
