import { describe, expect, it } from "vitest";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import {
	DOMAIN_LANE_BASE,
	x402PaymentListSchema,
} from "../src/lanes/domain/contract";
import type { DomainContext } from "../src/lanes/domain/read";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { readX402Facilitator } from "../src/lanes/domain/x402";
import {
	initialX402PaymentsSearch,
	x402PaymentQueryFromSearch,
} from "../ui/src/routes/x402-payments/format";
import { MPESA_REGISTRY } from "./support/payment-registry";

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const sdkPayment = (tail: number, status: string) => ({
	id: `x402_${uuid(tail)}`,
	object: "x402_payment",
	payment_intent_id: `pi_${uuid(tail + 100)}`,
	payment_attempt_id: `pat_${uuid(tail + 200)}`,
	customer_id: null,
	agent_identity_id: tail === 2 ? `agi_${uuid(900)}` : null,
	status,
	network: "base",
	asset_id: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
	payer: { type: "address", display: "0x1234••••abcd" },
	amount: 5,
	currency: "USD",
	resource_url: `https://api.example.com/v1/quote/${tail}`,
	method: "GET",
	facilitator_transaction: `0x${String(tail).repeat(64).slice(0, 64)}`,
	delivered_at: null,
	kept_at: null,
	created_at: 1_795_000_000 + tail,
	updated_at: 1_795_000_000 + tail,
});

const FIXTURE = [
	sdkPayment(1, "DELIVERED"),
	sdkPayment(2, "UNDELIVERED"),
	sdkPayment(3, "VOIDED"),
	sdkPayment(4, "UNDELIVERED"),
	sdkPayment(5, "DELIVERY_LOST"),
];

const REGISTRY = {
	...MPESA_REGISTRY,
	ids: () => ["EVM"],
	networkMeta: (provider: string, network: string) =>
		provider === "EVM" && network === "base"
			? { name: "Base", explorerTxTemplate: "https://basescan.org/tx/{tx}" }
			: null,
};

const laneOver = (
	options: {
		keep?: DomainWriteCallable;
		registry?: DomainContext["paymentRegistry"];
	} = {},
) => {
	const queries: unknown[] = [];
	const list: DomainWriteCallable = async ({ query }) => {
		queries.push(query);
		const status = query?.status;
		return {
			object: "list",
			data: FIXTURE.filter(
				(payment) => status === undefined || payment.status === status,
			),
			has_more: false,
			url: "/x402_payments",
		};
	};
	const unused: DomainWriteCallable = async () => {
		throw new Error("not called");
	};
	const lane = createDomainLane({
		// SAFETY: the x402 list route reads only paymentRegistry from the context.
		ctxPromise: Promise.resolve<DomainContext>({
			paymentRegistry: options.registry ?? REGISTRY,
			adapter: {} as DomainContext["adapter"],
			internalAdapter: {} as DomainContext["internalAdapter"],
		}),
		// SAFETY: the x402 routes call only x402Payments.list and x402Payments.keep.
		api: {
			x402Payments: { list, retrieve: unused, keep: options.keep ?? unused },
		} as DomainWriteCallables,
	});
	return { lane, queries };
};

describe("x402 payments in Studio", () => {
	it("lists exactly the UNDELIVERED rows of the fixture under the paid-but-undelivered filter", async () => {
		const { lane, queries } = laneOver();
		const query = x402PaymentQueryFromSearch({
			...initialX402PaymentsSearch,
			status: "UNDELIVERED",
		});
		const params = new URLSearchParams();
		params.set("limit", String(query.limit));
		params.set("status", String(query.status));
		const url = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/x402-payments?${params.toString()}`,
		);
		const match = matchDomainRoute(domainRoutes(lane), url, "GET");
		if (!match.ok) throw new Error("expected the x402 list route to match");

		const result = await match.route.handle(url);

		expect(result.status).toBe(200);
		const body = x402PaymentListSchema.parse(result.body);
		expect(body.data.map((payment) => payment.id)).toEqual([
			`x402_${uuid(2)}`,
			`x402_${uuid(4)}`,
		]);
		expect(body.data.every((payment) => payment.status === "UNDELIVERED")).toBe(
			true,
		);
		expect(queries).toEqual([{ limit: 50, status: "UNDELIVERED" }]);
	});

	it("maps the masked payer, the agent identity and an explorer link per network", async () => {
		const { lane } = laneOver();
		const { data } = await lane.listX402Payments({ limit: 10 });
		const second = data[1];
		expect(data).toHaveLength(5);
		expect(second).toMatchObject({
			payer: "0x1234••••abcd",
			networkName: "Base",
			agentIdentityId: `agi_${uuid(900)}`,
			resourceUrl: "https://api.example.com/v1/quote/2",
			method: "GET",
			amount: 5,
			currency: "USD",
			transactionUrl: `https://basescan.org/tx/0x${"2".repeat(64)}`,
		});
	});

	it("names the network from the activation report when no active adapter describes it", async () => {
		const { lane } = laneOver({
			registry: {
				...MPESA_REGISTRY,
				ids: () => [],
				activation: {
					mode: "test",
					storedMode: null,
					currencies: [],
					providers: [
						{
							key: "evm",
							name: "EVM",
							adapterId: "EVM",
							status: "inactive",
							packages: [],
							networks: [
								{
									id: "base",
									slug: "base",
									name: "Base",
									mode: "live",
									assets: [],
									state: "unset",
									ports: [],
									reasons: [],
									warnings: [],
								},
							],
						},
					],
				},
			},
		});
		const { data } = await lane.listX402Payments({ limit: 10 });
		expect(data[0]).toMatchObject({
			network: "base",
			networkName: "Base",
			transactionUrl: null,
		});
	});

	it("forwards the Idempotency-Key and the note when keeping a payment", async () => {
		const calls: unknown[] = [];
		const keep: DomainWriteCallable = async (request) => {
			calls.push(request);
			return { ...sdkPayment(2, "UNDELIVERED"), kept_at: 1_795_000_100 };
		};
		const { lane } = laneOver({ keep });
		const url = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/x402-payments/x402_${uuid(2)}/keep`,
		);
		const match = matchDomainRoute(domainRoutes(lane), url, "POST");
		if (!match.ok) throw new Error("expected the x402 keep route to match");

		const result = await match.route.handle(url, {
			actor: "ops-alice",
			note: "Delivered by email",
			idempotencyKey: "keep-x402-2",
		});

		expect(result.status).toBe(200);
		expect(calls).toEqual([
			{
				params: { id: `x402_${uuid(2)}` },
				body: { actor: "ops-alice", note: "Delivered by email" },
				headers: { "idempotency-key": "keep-x402-2" },
			},
		]);
	});

	it("shows the facilitator origin, whether it answers and the kinds it lists", async () => {
		const view = await readX402Facilitator({
			paymentRegistry: {
				...MPESA_REGISTRY,
				activation: {
					mode: "test",
					storedMode: null,
					currencies: [],
					providers: [],
					x402: {
						state: "configured",
						origin: "https://facilitator.example.com",
						reasons: [],
					},
				},
			},
			x402Facilitator: {
				origin: "https://facilitator.example.com",
				supported: async () => ({
					ok: true,
					value: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }],
				}),
			},
			internalAdapter: {
				listProviderNetworkHealth: async () => [
					{
						provider: "X402",
						network: "eip155:8453",
						status: "healthy",
						code: null,
						checked_at: new Date("2026-11-28T10:00:00.000Z"),
					},
					{
						provider: "EVM",
						network: "base",
						status: "healthy",
						code: null,
						checked_at: new Date("2026-11-28T10:00:00.000Z"),
					},
				],
			},
		});

		expect(view).toEqual({
			state: "configured",
			origin: "https://facilitator.example.com",
			reasons: [],
			answering: true,
			kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }],
			networks: [
				{
					network: "eip155:8453",
					status: "healthy",
					code: null,
					checkedAt: "2026-11-28T10:00:00.000Z",
				},
			],
		});
	});
});
