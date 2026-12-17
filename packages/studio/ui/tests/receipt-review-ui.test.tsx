// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import type { ReceiptDetail } from "../../src/lanes/domain/contract";
import { receiptResolveInputSchema } from "../../src/lanes/domain/contract";
import type { ReceiptResolveInput } from "../../src/lanes/domain/contract";
import type { ConnectorClient, Handshake } from "../src/lib/connector";
import { capturePairing } from "../src/lib/pairing";
import { CandidateAttemptRow } from "../src/routes/receipts/detail";
import { receiptAssetAmount } from "../src/routes/receipts/format";
import { RECEIPT_COLUMNS } from "../src/routes/receipts/list";
import {
	ReceiptReassignCard,
	ReceiptResolveCard,
} from "../src/routes/receipts/resolve";
import { ConnectionContext } from "../src/shell/connection";
import { SessionProvider } from "../src/shell/session";

let root: Root | null = null;

const RECEIPT_ID = "0199a0a0-0000-7000-8000-000000000081";
const ATTEMPT_A = "pat_0199a0a0-0000-7000-8000-000000000011";
const ATTEMPT_B = "pat_0199a0a0-0000-7000-8000-000000000012";

const HANDSHAKE: Handshake = {
	connectorVersion: "1.0.0",
	protocolVersion: "1.0",
	apiVersion: "2026-11-26",
	appName: "Fixture",
	environment: "development",
	readOnly: false,
};

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.resolve(HANDSHAKE),
};

const makeDetail = (overrides: Partial<ReceiptDetail> = {}): ReceiptDetail => ({
	receipt: {
		id: RECEIPT_ID,
		status: "NEEDS_REVIEW",
		match: "needs_review",
		provider: "EVM",
		network: "base",
		networkName: "Base",
		receiptNumber: "0xshort770",
		accountReference: "USD-REVIEW-770",
		amount: 770,
		currency: "USD",
		assetId: "USDC",
		assetAmount: "7700000",
		assetSymbol: "USDC",
		assetDecimals: 6,
		reviewReason: "short_transfer",
		payer: { type: "address", display: "0x3333...3333" },
		payerIdentifier: "0x3333333333333333333333333333333333333333",
		paymentLine: { text: "Base 0xshort770", explorerUrl: null },
		payerName: "Amina Achieng",
		payerPhone: "",
		payerPhoneMasked: false,
		paybill: "0x2222222222222222222222222222222222222222",
		account: "0x2222222222222222222222222222222222222222",
		invoiceId: null,
		invoiceNumber: null,
		paymentIntentId: null,
		transactionId: null,
		customerId: null,
		customerName: null,
		matchReason: null,
		screening: {
			status: "blocked",
			reason: "sanctions_match",
			provider: null,
			checkedAt: null,
		},
		unappliedAmount: 770,
		callbackId: null,
		occurredAt: "2026-11-10T10:00:00.000Z",
		receivedAt: "2026-11-10T10:00:00.000Z",
		createdAt: "2026-11-10T10:00:01.000Z",
		receiverReference: null,
		externalReference: "0xshort770",
		balanceAfter: null,
		providerTime: "20261110100000",
		updatedAt: "2026-11-10T10:00:01.000Z",
	},
	hintingAttempts: [
		{
			attemptId: ATTEMPT_A,
			paymentIntentId: "pi_0199a0a0-0000-7000-8000-000000000021",
			customerId: "cus_0199a0a0-0000-7000-8000-000000000031",
			customerName: "Amina Achieng",
			invoiceId: null,
			invoiceNumber: null,
			status: "PENDING",
			flow: "PAYER_TRANSFER",
			amount: 775,
			currency: "USD",
			assetId: "USDC",
			assetSymbol: "USDC",
			assetDecimals: 6,
			assetAmount: "7754213",
			assetAmountReceived: "0",
			shortfallBaseUnits: "50000",
			shortfallDisplay: "0.05",
			hintReference: "0xshort770",
			payerIdentifier: "0x2222222222222222222222222222222222222222",
			payerMatchesSender: "claimed",
			predatesAttempt: true,
			createdAt: "2026-11-10T10:05:00.000Z",
			expiresAt: "2026-11-10T11:05:00.000Z",
		},
		{
			attemptId: ATTEMPT_B,
			paymentIntentId: "pi_0199a0a0-0000-7000-8000-000000000022",
			customerId: "cus_0199a0a0-0000-7000-8000-000000000032",
			customerName: "Brian Otieno",
			invoiceId: null,
			invoiceNumber: null,
			status: "PENDING",
			flow: "PAYER_TRANSFER",
			amount: 775,
			currency: "USD",
			assetId: "USDC",
			assetSymbol: "USDC",
			assetDecimals: 6,
			assetAmount: "7754217",
			assetAmountReceived: "0",
			shortfallBaseUnits: "50000",
			shortfallDisplay: "0.05",
			hintReference: "0xshort770",
			payerIdentifier: null,
			payerMatchesSender: "none",
			predatesAttempt: false,
			createdAt: "2026-11-10T09:50:00.000Z",
			expiresAt: "2026-11-10T10:50:00.000Z",
		},
	],
	suggestedMatches: { late: [], short: [] },
	resolution: null,
	canReassignCredit: false,
	unresolvedOver7Days: true,
	raw: {},
	...overrides,
});

const mount = async (element: ReactElement): Promise<HTMLElement> => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(
			<RouterContextProvider router={router}>
				<QueryClientProvider client={queryClient}>
					<SessionProvider>
						<ConnectionContext.Provider
							value={{ client: CONNECTOR, handshake: HANDSHAKE }}
						>
							{element}
						</ConnectionContext.Provider>
					</SessionProvider>
				</QueryClientProvider>
			</RouterContextProvider>,
		);
	});
	return host;
};

const setNativeValue = async (
	input: HTMLInputElement | HTMLTextAreaElement,
	value: string,
): Promise<void> => {
	const prototype =
		input instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
	await act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
};

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
	capturePairing({
		location: {
			hash: `#token=${"a".repeat(43)}&port=4983`,
			pathname: "/",
			search: "",
		},
		storage: window.sessionStorage,
		stripHash: () => {},
	});
});

afterEach(async () => {
	if (root !== null) {
		await act(async () => {
			root?.unmount();
		});
		root = null;
	}
	document.body.innerHTML = "";
	sessionStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("receipt review and resolve UI", () => {
	it("shows irreversible notice, enforces safety confirmations, and posts apply_to_attempt with Idempotency-Key", async () => {
		const detail = makeDetail();
		const requests: Array<{ url: string; body: ReceiptResolveInput }> = [];
		vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
			requests.push({
				url,
				body: receiptResolveInputSchema.parse(
					JSON.parse(String(init?.body ?? "{}")),
				),
			});
			return new Response(JSON.stringify(detail), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});

		const host = await mount(
			<ReceiptResolveCard
				detail={detail}
				selectedAttemptId={` ${ATTEMPT_A} `}
				onSelectAttempt={() => {}}
				readOnly={null}
			/>,
		);

		expect(host.textContent).toContain("Resolving a receipt cannot be undone.");

		const actorInput = host.querySelector<HTMLInputElement>(
			'input[aria-label="Operator actor"]',
		);
		const noteInput = host.querySelector<HTMLInputElement>(
			'input[aria-label="Audit note"]',
		);
		const submit = host.querySelector<HTMLButtonElement>(
			".receipt-credit__actions button",
		);
		if (!actorInput || !noteInput || !submit) {
			throw new Error("Expected resolve form inputs and submit button");
		}

		await setNativeValue(actorInput, "ops@company.example");
		await act(async () => {
			submit.click();
		});
		expect(host.textContent).toContain(
			"Enter a resolution note explaining this decision.",
		);
		expect(requests).toHaveLength(0);

		await setNativeValue(noteInput, "Verified exchange fee deduction");

		const checkboxes = Array.from(
			host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
		);
		expect(checkboxes).toHaveLength(3);
		await act(async () => {
			submit.click();
		});
		expect(requests).toHaveLength(0);
		expect(host.textContent).toContain(
			"Confirm the screening override to continue.",
		);
		for (const box of checkboxes) {
			await act(async () => {
				box.click();
			});
		}

		await act(async () => {
			submit.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(requests).toHaveLength(1);
		expect(requests[0]!.url).toContain(
			`/api/studio/domain/receipts/${RECEIPT_ID}/resolve`,
		);
		expect(requests[0]!.body).toMatchObject({
			actor: "ops@company.example",
			action: "apply_to_attempt",
			paymentAttemptId: ATTEMPT_A,
			note: "Verified exchange fee deduction",
			overrideScreening: true,
			confirmCompetingHints: true,
			transferPredatesAttempt: true,
		});
		expect(requests[0]!.body.idempotencyKey.length).toBeGreaterThan(10);
	});

	it("shows Waiting for a second operator with the approval message when the resolution is held", async () => {
		const detail = makeDetail();
		const heldMessage =
			"Stored as operator approval oap_0199a0a0-0000-7000-8000-000000000099 because it picks one of several hinting attempts. The receipt does not change until another operator approves it, or you approve it yourself after 24 hours.";
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(
					JSON.stringify({
						code: "operator_approval_pending",
						message: heldMessage,
					}),
					{ status: 409, headers: { "content-type": "application/json" } },
				),
		);

		const host = await mount(
			<ReceiptResolveCard
				detail={detail}
				selectedAttemptId={ATTEMPT_A}
				onSelectAttempt={() => {}}
				readOnly={null}
			/>,
		);
		const actorInput = host.querySelector<HTMLInputElement>(
			'input[aria-label="Operator actor"]',
		);
		const noteInput = host.querySelector<HTMLInputElement>(
			'input[aria-label="Audit note"]',
		);
		const submit = host.querySelector<HTMLButtonElement>(
			".receipt-credit__actions button",
		);
		if (!actorInput || !noteInput || !submit) {
			throw new Error("Expected resolve form inputs and submit button");
		}
		await setNativeValue(actorInput, "ops@company.example");
		await setNativeValue(noteInput, "Verified exchange fee deduction");
		for (const box of host.querySelectorAll<HTMLInputElement>(
			'input[type="checkbox"]',
		)) {
			await act(async () => {
				box.click();
			});
		}

		await act(async () => {
			submit.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(host.textContent).toContain("Waiting for a second operator");
		expect(host.textContent).toContain(heldMessage);
	});

	it("renders reassign credit card with required actor and note fields", async () => {
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(JSON.stringify({ data: [], hasMore: false }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		const detail = makeDetail({
			canReassignCredit: true,
		});

		const host = await mount(
			<ReceiptReassignCard receipt={detail.receipt} readOnly={null} />,
		);

		expect(host.textContent).toContain("Reassign customer credit");
		expect(host.textContent).toContain("inflow reconciliation stays balanced");
	});

	it("shows the chain sender, block time against attempt creation and exact amount beside the claim", async () => {
		const detail = makeDetail();
		const candidate = detail.hintingAttempts[0]!;
		const host = await mount(
			<CandidateAttemptRow
				candidate={candidate}
				chainFacts={{
					sender: detail.receipt.payerIdentifier,
					blockTime: detail.receipt.occurredAt,
					assetId: detail.receipt.assetId,
					assetAmount: detail.receipt.assetAmount,
					assetSymbol: detail.receipt.assetSymbol,
					assetDecimals: detail.receipt.assetDecimals,
				}}
				selectable={false}
				selected={false}
				onSelect={() => {}}
			/>,
		);

		expect(
			host.querySelector('[data-slot="badge"][data-tone="info"]')?.textContent,
		).toBe("Pending");
		const claim = host.querySelector(
			`[data-testid="receipt-payer-claim-${ATTEMPT_A}"]`,
		);
		expect(claim?.textContent).toBe("Claimed, not proven");
		expect(claim?.closest('[data-tone="positive"]')).toBeNull();
		expect(
			host.querySelector(`[data-testid="receipt-chain-sender-${ATTEMPT_A}"]`)
				?.innerHTML,
		).toContain("0x3333333333333333333333333333333333333333");
		expect(
			host.querySelector(`[data-testid="receipt-block-time-${ATTEMPT_A}"]`)
				?.textContent,
		).toContain("\u22125m 0s vs attempt creation");
		expect(
			host.querySelector(`[data-testid="receipt-exact-amount-${ATTEMPT_A}"]`)
				?.textContent,
		).toBe("7.70 USDC");
	});

	it("shows a USDT receipt's exact amount with its own decimals beside a USDC hint", async () => {
		const detail = makeDetail();
		const host = await mount(
			<CandidateAttemptRow
				candidate={detail.hintingAttempts[0]!}
				chainFacts={{
					sender: detail.receipt.payerIdentifier,
					blockTime: detail.receipt.occurredAt,
					assetId: "USDT",
					assetAmount: "7700000",
					assetSymbol: "USDT",
					assetDecimals: 6,
				}}
				selectable={false}
				selected={false}
				onSelect={() => {}}
			/>,
		);

		expect(
			host.querySelector(`[data-testid="receipt-exact-amount-${ATTEMPT_A}"]`)
				?.textContent,
		).toBe("7.70 USDT");
	});
});

describe("receipt asset amount", () => {
	it("shows a 7700000 base-unit USDC receipt as 7.70 USDC on the receipt page", () => {
		expect(receiptAssetAmount(makeDetail().receipt)).toBe("7.70 USDC");
	});

	it("shows a 7700000 base-unit USDC receipt as 7.70 USDC in the receipts list", async () => {
		const column = RECEIPT_COLUMNS.find(
			(candidate) => candidate.id === "assetAmount",
		);
		const host = await mount(<>{column?.cell(makeDetail().receipt)}</>);
		expect(host.textContent).toBe("7.70 USDC");
		expect(column?.kind).toBe("money");
	});

	it("keeps the stored base units and asset id when the registry has no such asset", () => {
		expect(
			receiptAssetAmount({
				...makeDetail().receipt,
				assetId: "eip155:8453/erc20:0xabc",
				assetSymbol: null,
				assetDecimals: null,
			}),
		).toBe("7700000 eip155:8453/erc20:0xabc");
	});

	it("shows nothing when the receipt has no asset amount", () => {
		expect(
			receiptAssetAmount({ ...makeDetail().receipt, assetAmount: null }),
		).toBeNull();
	});
});
