import { billing } from "./billing";

type Agency = {
	customerId: string;
	externalId: string; // your own ID for the agency, used by meter events
	agentId: string;
	policyId: string;
};
type ModelRun = { id: string; input: number; output: number };

// Bill the agency for the tokens each model request used
export async function recordTokens(agency: Agency, run: ModelRun) {
	await billing.meterEvents.create({
		external_customer_id: agency.externalId,
		event_name: "llm.tokens",
		properties: { input_tokens: run.input, output_tokens: run.output },
		idempotency_key: run.id,
	});
}

// Every flight, hotel or activity search is KES 15
export async function recordSearch(agency: Agency, searchId: string) {
	await billing.meterEvents.create({
		external_customer_id: agency.externalId,
		event_name: "supplier.search",
		idempotency_key: searchId,
	});
}

// Bookings up to KES 200,000 each, once a person approves
export async function setTravelBudget(agency: Agency) {
	await billing.agents.policies.create({
		agent_identity_id: agency.agentId,
		name: "Travel bookings",
		max_amount: 20_000_000, // KES 200,000 in cents
		required_approvals: 1,
	});
}

// Tools the agent calls to book the trip it planned
export const tools = {
	quoteTrip: (agency: Agency, tripPriceId: string) =>
		billing.agents.quotes.create({
			agent_identity_id: agency.agentId,
			customer_id: agency.customerId,
			authorization_policy_id: agency.policyId,
			line_items: [{ price_id: tripPriceId, quantity: 1 }],
		}),
	requestBooking: (quoteId: string) =>
		billing.agents.orders.create({ quote_id: quoteId }),
};

// A travel consultant approves before suppliers are paid
export async function approveBooking(orderId: string, consultantId: string) {
	await billing.agents.orders.approve({
		id: orderId,
		approved_by_type: "human",
		approved_by_id: consultantId,
	});
}
