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
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type {
	PaymentAttemptSummary,
	PaymentIntentDetail,
} from "../../src/lanes/domain/contract";
import { AttemptTimelineCard } from "../src/routes/payment-intents/lifecycle-card";
import { ProviderReferences } from "../src/routes/payment-intents/provider-references";

let root: Root | null = null;

const RECEIPT_ID = "019b0000-0000-7000-8000-000000006a34";
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const HASH = `0x${"ab".repeat(32)}`;
const EXPLORER = `https://basescan.org/tx/${HASH}`;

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

const attempt = (
	overrides: Partial<PaymentAttemptSummary> = {},
): PaymentAttemptSummary => ({
	id: "pat_01",
	provider: "EVM",
	network: "base",
	networkName: "Base",
	flow: "PAYER_TRANSFER",
	status: "SUCCEEDED",
	amount: 770,
	currency: "USD",
	assetId: "eip155:8453/erc20:0xusdc",
	assetSymbol: "USDC",
	assetDecimals: 6,
	assetAmount: "7700000",
	assetAmountReceived: "7700000",
	payer: { type: "address", display: PAYER },
	receivingAddress: null,
	payerMatchesSender: "none",
	disputeFacts: null,
	paymentLine: { text: `Base ${HASH}`, explorerUrl: EXPLORER },
	providerReference: HASH,
	transactionHash: HASH,
	error: null,
	receiptId: null,
	expiresAt: null,
	createdAt: "2026-11-20T09:00:00.000Z",
	updatedAt: "2026-11-20T09:01:00.000Z",
	...overrides,
});

const detail = (
	intent: Partial<PaymentIntentDetail["intent"]>,
	rest: Partial<Omit<PaymentIntentDetail, "intent">>,
): PaymentIntentDetail => ({
	intent: {
		id: "pi_019b0000-0000-7000-8000-000000000001",
		status: "SUCCEEDED",
		provider: "EVM",
		amount: 770,
		currency: "USD",
		customerId: null,
		customerName: null,
		phoneNumber: "0x7099••••79C8",
		receiptNumber: null,
		checkoutRequestId: null,
		callback: "none",
		invoiceId: null,
		failureCode: null,
		failureMessage: null,
		providerCode: null,
		description: null,
		createdAt: "2026-11-20T09:00:00.000Z",
		subscriptionId: null,
		providerTransactionId: null,
		idempotencyKey: null,
		error: null,
		metadata: null,
		providerMetadata: null,
		completedAt: "2026-11-20T09:01:00.000Z",
		canceledAt: null,
		updatedAt: "2026-11-20T09:01:00.000Z",
		needsReconciliation: false,
		reconciliation: null,
		lastError: null,
		...intent,
	},
	attempts: [],
	attemptsTruncated: false,
	callbacks: [],
	transactions: [],
	refunds: [],
	events: [],
	paybillReceiptId: null,
	invoice: null,
	checkoutSessionId: null,
	refundTarget: null,
	...rest,
});

const fieldValue = (host: HTMLElement, label: string): Element | null =>
	[...host.querySelectorAll(".domain-field")]
		.find(
			(field) =>
				field.querySelector(".domain-field__label")?.textContent === label,
		)
		?.querySelector(".domain-field__value") ?? null;

const labels = (host: HTMLElement): string[] =>
	[...host.querySelectorAll(".domain-field__label")].map(
		(label) => label.textContent ?? "",
	);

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

describe("payment intent provider references", () => {
	it("does not call a hosted checkout a card payment based on the first offered channel", async () => {
		const checkout = attempt({
			flow: "HOSTED",
			provider: "gateway",
			network: "card",
			networkName: "Card",
			providerReference: "order-42",
			payer: null,
			transactionHash: null,
			paymentLine: { text: "order-42", explorerUrl: null },
		});
		const host = await mount(
			<AttemptTimelineCard detail={detail({}, { attempts: [checkout] })} />,
		);
		expect(host.textContent).toContain("Hosted");
		expect(host.textContent).not.toContain("Card");
		expect(host.textContent).not.toContain("Payment line");
	});

	it.each(["HOSTED", "POPUP"])(
		"shows only the winning %s checkout identifiers across retries",
		async (flow) => {
			const host = await mount(
				<ProviderReferences
					detail={detail(
						{
							provider: "gateway",
							phoneNumber: "+254712345678",
							providerTransactionId: "txn-42",
							providerMetadata: {
								checkout_request_id: "old-request",
								access_code: "private",
							},
						},
						{
							attempts: [
								attempt({
									provider: "gateway",
									network: "card",
									networkName: "Card",
									flow,
									payer: null,
									transactionHash: null,
									providerReference: "order-42",
									paymentLine: null,
								}),
								attempt({ status: "SUCCEEDED_LATE" }),
								attempt({ status: "FAILED" }),
							],
						},
					)}
				/>,
			);
			expect(fieldValue(host, "Provider")?.textContent).toBe("Gateway");
			expect(
				fieldValue(host, "Provider reference")?.querySelector("button")?.title,
			).toBe("order-42");
			expect(
				fieldValue(host, "Provider transaction ID")?.querySelector("button")
					?.title,
			).toBe("txn-42");
			expect(labels(host)).not.toContain("Phone");
			expect(labels(host)).not.toContain("Request ID");
			expect(host.textContent).not.toContain("private");
		},
	);

	it("keeps a transfer hash when the sender is unknown without using a phone as an address", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{ phoneNumber: "+254712345678", providerTransactionId: HASH },
					{ attempts: [attempt({ payer: null })] },
				)}
			/>,
		);
		expect(fieldValue(host, "Transaction hash")?.textContent).toBe(HASH);
		expect(labels(host)).toEqual(["Provider", "Transaction hash"]);
	});

	it("leaves out an empty group before a provider is selected", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail({ provider: "", phoneNumber: null }, {})}
			/>,
		);
		expect(host.textContent).toBe("");
	});

	it("labels a chain payer as the payer address and links the transaction hash to the explorer", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{},
					{ attempts: [attempt()], paybillReceiptId: RECEIPT_ID },
				)}
			/>,
		);

		expect(labels(host)).toContain("Payer address");
		expect(labels(host)).not.toContain("Phone");
		expect(
			fieldValue(host, "Payer address")?.querySelector("button")?.title,
		).toBe(PAYER);

		const hash = fieldValue(host, "Transaction hash");
		const link = hash?.querySelector("a");
		expect(link?.textContent).toBe(HASH);
		expect(link?.getAttribute("href")).toBe(EXPLORER);
		expect(link?.getAttribute("target")).toBe("_blank");

		const receipt = fieldValue(host, "Receipt");
		expect(receipt?.querySelector("a")?.getAttribute("href")).toBe(
			`/receipts/${RECEIPT_ID}`,
		);
		expect(labels(host)).not.toContain("Request ID");
		expect(labels(host)).not.toContain("Merchant request ID");
	});

	it("copies the full transaction hash when the network has no explorer", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{},
					{
						attempts: [
							attempt({
								paymentLine: { text: `Base ${HASH}`, explorerUrl: null },
							}),
						],
					},
				)}
			/>,
		);

		const hash = fieldValue(host, "Transaction hash");
		expect(hash?.querySelector("button")?.title).toBe(HASH);
		expect(hash?.querySelector("a")).toBeNull();
		expect(labels(host)).not.toContain("Receipt");
	});

	it("keeps the phone and the M-PESA receipt number for an M-PESA intent", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{
						provider: "DARAJA",
						currency: "KES",
						phoneNumber: "07••••5678",
						providerMetadata: { provider_receipt_number: "TJK4H7Q2XP" },
					},
					{
						attempts: [
							attempt({
								provider: "DARAJA",
								flow: "PUSH_PROMPT",
								providerReference: "TJK4H7Q2XP",
								network: "mpesa",
								payer: { type: "phone", display: "+254712345678" },
								transactionHash: null,
								paymentLine: null,
							}),
						],
						paybillReceiptId: RECEIPT_ID,
					},
				)}
			/>,
		);

		expect(labels(host)).toContain("Phone");
		expect(labels(host)).not.toContain("Payer address");
		expect(labels(host)).not.toContain("Transaction hash");
		expect(fieldValue(host, "Phone")?.textContent).toBe("07••••5678");
		expect(labels(host)).not.toContain("Provider reference");
		const receipt = fieldValue(host, "Receipt")?.querySelector("a");
		expect(receipt?.textContent).toBe("TJK4H7Q2XP");
		expect(receipt?.getAttribute("href")).toBe(`/receipts/${RECEIPT_ID}`);
	});

	it("keeps the M-PESA labels for an intent with no attempts yet", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{ provider: "DARAJA", phoneNumber: "+254712345678" },
					{},
				)}
			/>,
		);

		expect(labels(host)).toContain("Phone");
		expect(labels(host)).not.toContain("Payer address");
	});
});
