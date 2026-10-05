import { billing } from "./billing";

type ModelRun = { id: string; input: number; output: number };
type Agent = { id: string; policyId: string; customerId: string };

// Bill the tokens each model request used
export async function recordTokens(userId: string, run: ModelRun) {
	await billing.meterEvents.create({
		external_customer_id: userId,
		event_name: "llm.tokens",
		properties: { input_tokens: run.input, output_tokens: run.output },
		idempotency_key: run.id,
	});
}

// Up to KES 5,000 per purchase, once a person approves
export async function setBudget(agentId: string) {
	await billing.agents.policies.create({
		agent_identity_id: agentId,
		name: "Research budget",
		max_amount: 5_000,
		required_approvals: 1,
	});
}

// Tools the agent calls to buy a dataset license
export const tools = {
	quoteDataset: (agent: Agent, priceId: string) =>
		billing.agents.quotes.create({
			agent_identity_id: agent.id,
			customer_id: agent.customerId,
			authorization_policy_id: agent.policyId,
			line_items: [{ price_id: priceId, quantity: 1 }],
		}),
	placeOrder: (quoteId: string) =>
		billing.agents.orders.create({ quote_id: quoteId }),
};

// A teammate approves the order before anything is paid
export async function approveOrder(orderId: string, userId: string) {
	await billing.$api.agents.orders.approve({
		params: { id: orderId },
		body: { approved_by_type: "human", approved_by_id: userId },
	});
}
