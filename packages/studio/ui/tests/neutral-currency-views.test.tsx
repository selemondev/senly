// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type {
	MrrReport,
	PaymentIntentDetail,
	ProviderReportEntry,
	RefundFull,
} from "../../src/lanes/domain/contract";
import { CustomerBalanceLines } from "../src/routes/customers/balance";
import { AttemptTimelineCard } from "../src/routes/payment-intents/lifecycle-card";
import { ProviderCard } from "../src/routes/providers/index";
import {
	refundAllowsAttachTransaction,
	RefundDetailView,
} from "../src/routes/refunds/detail";
import {
	hasUnknownOutcomeReference,
	validateRefundForm,
} from "../src/routes/refunds/write";
import {
	groupMrrByCurrency,
	MrrCurrencyCard,
} from "../src/routes/reports/index";

let root: Root | null = null;

const mount = async (element: ReactElement): Promise<HTMLElement> => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(
			<RouterContextProvider router={router}>{element}</RouterContextProvider>,
		);
	});
	return host;
};

const baseRefund = (overrides: Partial<RefundFull> = {}): RefundFull => ({
	id: "ref_40080000-0001-4000-8000-000004c4b401",
	paymentIntentId: "pi_40050000-0001-4000-8000-000004c4b401",
	provider: "DARAJA",
	amount: 150_000,
	currency: "KES",
	reason: "REQUESTED_BY_CUSTOMER",
	status: "PENDING",
	sendStatus: "not_sent",
	mode: "provider",
	reference: "ref-001",
	error: null,
	review: null,
	createdAt: "2026-10-30T09:00:00.000Z",
	customerId: "cus_40010000-0007-4000-8000-0000000f4247",
	customerName: "Amina Achieng",
	transactionId: null,
	fromBalance: false,
	description: "Customer refund",
	providerReference: null,
	testClockId: null,
	idempotencyKey: null,
	metadata: null,
	providerMetadata: null,
	succeededAt: null,
	failedAt: null,
	canceledAt: null,
	transferStatus: null,
	destination: null,
	network: null,
	destinationOverride: false,
	sourceOverride: false,
	sentFrom: null,
	providerReceipt: null,
	reviewRequiredAt: null,
	reviewReason: null,
	screeningResult: null,
	screenedAt: null,
	transferFailsAt: null,
	errorField: null,
	approvalId: null,
	updatedAt: "2026-10-30T09:01:00.000Z",
	...overrides,
});

const baseIntentDetail = (
	overrides: Partial<PaymentIntentDetail> = {},
): PaymentIntentDetail => ({
	intent: {
		id: "pi_40050000-0001-4000-8000-000004c4b401",
		status: "SUCCEEDED",
		provider: "EVM",
		amount: 775,
		currency: "USD",
		customerId: "cus_40010000-0007-4000-8000-0000000f4247",
		customerName: "Amina Achieng",
		phoneNumber: null,
		receiptNumber: null,
		checkoutRequestId: null,
		callback: "none",
		invoiceId: null,
		failureCode: null,
		failureMessage: null,
		providerCode: null,
		description: "Subscription charge",
		createdAt: "2026-10-30T09:00:00.000Z",
		subscriptionId: null,
		providerTransactionId: null,
		idempotencyKey: null,
		error: null,
		metadata: null,
		providerMetadata: null,
		completedAt: "2026-10-30T09:01:30.000Z",
		canceledAt: null,
		updatedAt: "2026-10-30T09:01:30.000Z",
		needsReconciliation: false,
		reconciliation: null,
		lastError: null,
	},
	attempts: [],
	callbacks: [],
	transactions: [],
	refunds: [],
	events: [],
	paybillReceiptId: null,
	invoice: null,
	checkoutSessionId: null,
	refundTarget: null,
	...overrides,
});

beforeAll(() => {
	// SAFETY: React 19 reads IS_REACT_ACT_ENVIRONMENT off globalThis in happy-dom test runs.
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
	if (root !== null) {
		await act(async () => {
			root?.unmount();
		});
		root = null;
	}
	document.body.innerHTML = "";
});

describe("provider-neutral per-currency Studio views", () => {
	it("shows two separate balance lines for a customer with KES 1,500 and USD 7.75 balances", async () => {
		const host = await mount(
			<CustomerBalanceLines balances={{ KES: 150_000, USD: 775 }} />,
		);

		const lines = host.querySelectorAll(".customer-balances__line");
		expect(lines).toHaveLength(2);
		expect(
			host.querySelector('[data-testid="customer-balance-line-KES"]')
				?.textContent,
		).toContain("1,500.00");
		expect(
			host.querySelector('[data-testid="customer-balance-line-USD"]')
				?.textContent,
		).toContain("7.75");
	});

	it("shows no resend action for a refund stored as outcome_unknown and refuses a duplicate start for the same reference", async () => {
		const onResend = vi.fn();
		const refund = baseRefund({
			status: "FAILED",
			sendStatus: "outcome_unknown",
			reference: "dup-ref-42",
		});

		const host = await mount(
			<RefundDetailView
				refund={refund}
				events={[]}
				callbacks={[]}
				onResend={onResend}
				showRelated={false}
			/>,
		);

		expect(host.textContent).toContain("outcome_unknown");
		const buttonLabels = [...host.querySelectorAll("button")].map(
			(button) => button.textContent?.trim() ?? "",
		);
		expect(buttonLabels).not.toContain("Resend refund");

		expect(hasUnknownOutcomeReference([refund], "dup-ref-42")).toBe(true);
		const verdict = validateRefundForm(
			{
				mode: "provider",
				amount: "1500",
				reason: "",
				reference: "dup-ref-42",
				providerReference: "",
				actor: "",
				destination: "",
				destinationOverride: false,
				repeatChecked: true,
				description: "",
			},
			{
				paymentIntentId: refund.paymentIntentId,
				currency: "KES",
				target: {
					mode: "provider",
					network: null,
					networkName: null,
					payer: null,
					step: 100,
					refundable: 150_000,
				},
				existingRefunds: [refund],
			},
		);
		expect(verdict.state).toBe("invalid");
		if (verdict.state === "invalid") {
			expect(verdict.errors.reference).toContain("unknown start outcome");
		}
	});

	it("shows waiting for a second operator with the approval link and offers no attach action for a refund in awaiting_approval", async () => {
		const onAttach = vi.fn();
		const awaiting = baseRefund({
			mode: "recorded",
			transferStatus: "awaiting_approval",
			screeningResult: "review",
			approvalId: "0199a0a0-0000-7000-8000-0000000000aa",
		});

		const host = await mount(
			<RefundDetailView
				refund={awaiting}
				events={[]}
				callbacks={[]}
				onAttach={onAttach}
				showRelated={false}
			/>,
		);

		expect(host.textContent).toContain("Waiting for a second operator");
		expect(host.textContent).toContain("Held for review");
		const approval = [...host.querySelectorAll("a")].find(
			(link) => link.textContent?.trim() === "Open approval",
		);
		expect(approval?.getAttribute("href")).toContain(
			"/database/operator_approvals",
		);
		const buttonLabels = [...host.querySelectorAll("button")].map(
			(button) => button.textContent?.trim() ?? "",
		);
		expect(buttonLabels).not.toContain("Attach transfer");

		const ready = await mount(
			<RefundDetailView
				refund={baseRefund({
					mode: "recorded",
					transferStatus: "awaiting_transfer",
				})}
				events={[]}
				callbacks={[]}
				onAttach={onAttach}
				showRelated={false}
			/>,
		);
		expect(ready.textContent).toContain("Waiting for the transfer");
		const readyButtons = [...ready.querySelectorAll("button")].map(
			(button) => button.textContent?.trim() ?? "",
		);
		expect(readyButtons).toContain("Attach transfer");
	});

	it("shows a checking recorded refund with the time it fails if the transfer is not found, and the failed check of a rejected one", async () => {
		const checking = await mount(
			<RefundDetailView
				refund={baseRefund({
					mode: "recorded",
					status: "PROCESSING",
					transferStatus: "checking",
					transferFailsAt: "2026-10-31T09:00:00.000Z",
					reviewRequiredAt: "2026-10-30T09:05:00.000Z",
					reviewReason: "screening_review",
				})}
				events={[]}
				callbacks={[]}
				showRelated={false}
			/>,
		);
		expect(checking.textContent).toContain("Checking the transfer");
		expect(checking.textContent).toContain("Fails if not found");
		expect(checking.textContent).toContain("Review required");
		expect(checking.textContent).toContain("screening_review");

		const rejected = await mount(
			<RefundDetailView
				refund={baseRefund({
					mode: "recorded",
					status: "FAILED",
					transferStatus: "rejected",
					errorField: "destination",
				})}
				events={[]}
				callbacks={[]}
				showRelated={false}
			/>,
		);
		expect(rejected.textContent).toContain("Failed check");
		expect(rejected.textContent).toContain("destination");
	});

	it('renders "Claimed, not proven" without any match indicator and displays dispute chain facts and the receiving address', async () => {
		const detail = baseIntentDetail({
			attempts: [
				{
					id: "att_01",
					status: "SUCCEEDED",
					provider: "EVM",
					network: "base",
					networkName: "Base",
					flow: "payer_transfer",
					amount: 775,
					currency: "USD",
					assetId: "usdc-base",
					assetSymbol: "USDC",
					assetDecimals: 6,
					assetAmount: "7.75",
					assetAmountReceived: "7.750000",
					payer: {
						type: "address",
						display: "0xabc0000000000000000000000000000000000001",
					},
					receivingAddress: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
					payerMatchesSender: "claimed",
					transactionHash: "0xtxhash0001",
					paymentLine: {
						text: "0xtxhash0001",
						explorerUrl: "https://basescan.org/tx/0xtxhash0001",
					},
					error: null,
					receiptId: null,
					disputeFacts: {
						sender: "0xdef0000000000000000000000000000000000002",
						blockTime: "2026-10-30T09:01:00.000Z",
						attemptCreatedAt: "2026-10-30T09:00:00.000Z",
						exactAmount: "7.750000",
						assetSymbol: "USDC",
						currency: "USD",
						amount: 775,
						transactionHash: "0xtxhash0001",
					},
					createdAt: "2026-10-30T09:00:00.000Z",
					expiresAt: null,
					updatedAt: "2026-10-30T09:01:00.000Z",
				},
			],
		});

		const host = await mount(<AttemptTimelineCard detail={detail} />);

		const claim = host.querySelector(
			'[data-testid="payer-match-claim-att_01"]',
		);
		expect(claim?.textContent).toBe("Claimed, not proven");
		expect(claim?.closest('[data-tone="positive"]')).toBeNull();
		expect(claim?.textContent?.toLowerCase()).not.toContain("verified");
		expect(claim?.textContent?.toLowerCase()).not.toContain("matched");

		const dispute = host.querySelector(
			'[data-testid="attempt-dispute-facts-att_01"]',
		);
		expect(
			host
				.querySelector('[data-testid="attempt-timeline-item-att_01"]')
				?.querySelector(
					'[aria-label="Copy receiving address 0x8ba1f109551bD432803012645Ac136ddd64DBA72"]',
				),
		).not.toBeNull();
		expect(dispute?.textContent).toContain("Dispute chain facts");
		expect(dispute?.innerHTML).toContain(
			"0xdef0000000000000000000000000000000000002",
		);
		expect(dispute?.textContent).toContain("+1m 0s vs attempt creation");
		expect(dispute?.textContent).toContain("7.750000 USDC");
		expect(dispute?.innerHTML).toContain("0xtxhash0001");
	});

	it("shows an attempt's asset amount and exact amount in whole units with the asset's decimals", async () => {
		const detail = baseIntentDetail({
			attempts: [
				{
					id: "att_02",
					status: "SUCCEEDED",
					provider: "EVM",
					network: "base",
					networkName: "Base",
					flow: "payer_transfer",
					amount: 770,
					currency: "USD",
					assetId: "eip155:8453/erc20:0xusdc",
					assetSymbol: "USDC",
					assetDecimals: 6,
					assetAmount: "7700000",
					assetAmountReceived: "7700000",
					payer: {
						type: "address",
						display: "0xabc0000000000000000000000000000000000001",
					},
					receivingAddress: null,
					payerMatchesSender: "none",
					transactionHash: null,
					paymentLine: null,
					error: null,
					receiptId: null,
					disputeFacts: {
						sender: "0xabc0000000000000000000000000000000000001",
						blockTime: null,
						attemptCreatedAt: "2026-10-30T09:00:00.000Z",
						exactAmount: "7700000",
						assetSymbol: "USDC",
						currency: "USD",
						amount: 770,
						transactionHash: null,
					},
					createdAt: "2026-10-30T09:00:00.000Z",
					expiresAt: null,
					updatedAt: "2026-10-30T09:01:00.000Z",
				},
			],
		});

		const host = await mount(<AttemptTimelineCard detail={detail} />);
		const item = host.querySelector(
			'[data-testid="attempt-timeline-item-att_02"]',
		);
		const dispute = host.querySelector(
			'[data-testid="attempt-dispute-facts-att_02"]',
		);
		expect(item?.textContent).toContain("Asset amount7.70 USDC");
		expect(dispute?.textContent).toContain("Exact amount7.70 USDC");
		expect(item?.textContent).not.toContain("7700000");
	});

	it("renders ProviderCard with contract-typed string assets, package status, and structured reasons", async () => {
		const entry: ProviderReportEntry = {
			key: "evm",
			name: "EVM",
			adapterId: "EVM",
			status: "active",
			packages: [{ name: "viem", range: "^2.0.0", loaded: true }],
			networks: [
				{
					id: "base",
					slug: "base",
					name: "Base",
					mode: "live",
					assets: ["USDC", "USDT"],
					state: "active",
					ports: ["collect", "refund"],
					reasons: [
						{
							kind: "missing_variable",
							variable: "SENLY_EVM_RPC_URL",
						},
					],
					warnings: [{ kind: "receiving_account_changed" }],
				},
			],
		};

		const host = await mount(<ProviderCard entry={entry} />);

		expect(host.textContent).toContain("USDC, USDT");
		expect(host.textContent).toContain("viem@^2.0.0 (loaded)");
		expect(host.textContent).toContain("Missing SENLY_EVM_RPC_URL");
		expect(host.textContent).toContain("Receiving account changed");
		expect(host.textContent).not.toContain("[object Object]");
	});

	it("groups contract-typed MrrReport periods into one MRR card per currency", async () => {
		const report: MrrReport = {
			interval: "month",
			start: "2026-09-01T00:00:00.000Z",
			end: "2026-10-31T23:59:59.000Z",
			data: [
				{
					periodStart: "2026-10-01T00:00:00.000Z",
					periodEnd: "2026-10-31T23:59:59.000Z",
					currency: "KES",
					mrr: 450_000,
					arr: 5_400_000,
					startingMrr: 400_000,
					newMrr: 50_000,
					expansionMrr: 0,
					contractionMrr: 0,
					churnedMrr: 0,
					netNewMrr: 50_000,
					activeCustomers: 3,
					newCustomers: 1,
				},
				{
					periodStart: "2026-10-01T00:00:00.000Z",
					periodEnd: "2026-10-31T23:59:59.000Z",
					currency: "USD",
					mrr: 2_500,
					arr: 30_000,
					startingMrr: 2_500,
					newMrr: 0,
					expansionMrr: 0,
					contractionMrr: 0,
					churnedMrr: 0,
					netNewMrr: 0,
					activeCustomers: 1,
					newCustomers: 0,
				},
			],
		};

		const groups = groupMrrByCurrency(report.data);
		expect(groups.map((g) => g.currency)).toEqual(["KES", "USD"]);

		const host = await mount(
			<div>
				{groups.map((group) => (
					<MrrCurrencyCard key={group.currency} group={group} />
				))}
			</div>,
		);
		expect(
			host.querySelector('[data-testid="mrr-amount-KES"]')?.textContent,
		).toContain("4,500.00");
		expect(
			host.querySelector('[data-testid="mrr-amount-USD"]')?.textContent,
		).toContain("25.00");
	});

	it("only permits attaching a transfer to a pending refund awaiting its transfer", () => {
		expect(
			refundAllowsAttachTransaction(
				baseRefund({ transferStatus: "awaiting_transfer" }),
			),
		).toBe(true);
		expect(refundAllowsAttachTransaction(baseRefund())).toBe(false);
		expect(
			refundAllowsAttachTransaction(
				baseRefund({ transferStatus: "awaiting_approval" }),
			),
		).toBe(false);
		expect(
			refundAllowsAttachTransaction(
				baseRefund({ status: "PROCESSING", transferStatus: "checking" }),
			),
		).toBe(false);
	});
});
