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

import type {
	RefundDetail,
	RefundSummary,
	RefundTarget,
} from "../../src/lanes/domain/contract";
import {
	connectorBaseUrl,
	type ConnectorClient,
	type Handshake,
} from "../src/lib/connector";
import { capturePairing } from "../src/lib/pairing";
import {
	emptyRefundForm,
	EXCHANGE_WARNING,
	lookAlikeRefunds,
	RefundCreateSheet,
	refundDisabledReason,
	RefundTransferSheet,
	validateRefundForm,
} from "../src/routes/refunds/write";
import type { RefundFormValues } from "../src/routes/refunds/write";
import { ConnectionContext } from "../src/shell/connection";
import { SessionProvider } from "../src/shell/session";

let root: Root | null = null;

const INTENT_ID = "pi_0199a0a0-0000-7000-8000-000000000091";
const REFUND_ID = "ref_0199a0a0-0000-7000-8000-000000000090";
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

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

const MPESA: RefundTarget = {
	partialRefunds: true,
	externalReversal: true,
	mode: "provider",
	network: "mpesa",
	networkName: "M-PESA",
	payer: null,
	step: 100,
	refundable: 150_000,
};

const USDC: RefundTarget = {
	partialRefunds: false,
	externalReversal: false,
	mode: "recorded",
	network: "base",
	networkName: "Base",
	payer: PAYER,
	step: 1,
	refundable: 775,
};

const summary = (overrides: Partial<RefundSummary> = {}): RefundSummary => ({
	id: REFUND_ID,
	paymentIntentId: INTENT_ID,
	provider: "DARAJA",
	mode: "provider",
	status: "PENDING",
	sendStatus: "not_sent",
	reference: null,
	amount: 150_000,
	currency: "KES",
	reason: "OTHER",
	error: null,
	review: null,
	transferStatus: null,
	destination: null,
	createdAt: "2026-11-20T09:00:00.000Z",
	...overrides,
});

const detail = (
	overrides: Partial<RefundDetail["refund"]> = {},
): RefundDetail => ({
	refund: {
		...summary(),
		supportedMode: "provider",
		customerId: "cus_0199a0a0-0000-7000-8000-000000000092",
		customerName: "Amina Achieng",
		transactionId: null,
		fromBalance: false,
		providerReference: null,
		providerMetadata: null,
		idempotencyKey: null,
		description: null,
		metadata: null,
		testClockId: null,
		succeededAt: null,
		failedAt: null,
		canceledAt: null,
		updatedAt: "2026-11-20T09:00:00.000Z",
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
		...overrides,
	},
	events: [],
	callbacks: [],
});

const form = (overrides: Partial<RefundFormValues> = {}): RefundFormValues => ({
	mode: "recorded",
	amount: "7.75",
	reason: "REQUESTED_BY_CUSTOMER",
	reference: "",
	providerReference: "",
	actor: "ops-wanjiku",
	destination: PAYER,
	destinationOverride: false,
	repeatChecked: false,
	description: "",
	...overrides,
});

type Request = { url: string; body: unknown };

const stubLane = (answer: RefundDetail): Request[] => {
	const requests: Request[] = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		requests.push({
			url,
			body: init?.body === undefined ? null : JSON.parse(String(init.body)),
		});
		return new Response(JSON.stringify(answer), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	});
	return requests;
};

const mount = async (element: ReactElement): Promise<void> => {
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
};

const button = (label: string): HTMLButtonElement => {
	const found = [...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (found === undefined) throw new Error(`no "${label}" button`);
	return found;
};

const checkbox = (label: string): HTMLElement => {
	const found = [...document.querySelectorAll("label")].find((candidate) =>
		candidate.textContent?.includes(label),
	);
	const control =
		found?.querySelector<HTMLElement>('input[type="checkbox"]') ??
		found?.querySelector<HTMLElement>('[role="checkbox"]');
	if (control === null || control === undefined) {
		throw new Error(`no "${label}" checkbox`);
	}
	return control;
};

const settle = async (action: () => void): Promise<void> => {
	await act(async () => {
		action();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
};

const type = async (input: HTMLInputElement, value: string): Promise<void> => {
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
};

const inputLabelled = (label: string): HTMLInputElement => {
	const found = [...document.querySelectorAll("label")].find((candidate) => {
		const copy = candidate.cloneNode(true);
		if (!(copy instanceof Element)) return false;
		for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
			hidden.remove();
		}
		return copy.textContent?.trim() === label;
	});
	const id = found?.getAttribute("for");
	const input =
		id === null || id === undefined ? null : document.getElementById(id);
	if (!(input instanceof HTMLInputElement)) {
		throw new Error(`no input labelled "${label}"`);
	}
	return input;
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

describe("refund create form", () => {
	it("prevents opening a refund for an unsupported or fully refunded payment", () => {
		expect(refundDisabledReason(null)).toBeTruthy();

		expect(refundDisabledReason({ ...MPESA, refundable: 0 })).toBeTruthy();
		expect(refundDisabledReason(USDC)).toBeNull();
	});

	it("preserves an unsaved transfer reference until discard is confirmed", async () => {
		const onOpenChange = vi.fn();
		await mount(
			<RefundTransferSheet
				refund={
					detail({
						mode: "recorded",
						destination: OTHER,
						supportedMode: "recorded",
						transferStatus: "awaiting_transfer",
					}).refund
				}
				open
				onOpenChange={onOpenChange}
			/>,
		);
		const reference = inputLabelled("Transaction reference");
		await type(reference, "transfer-345");
		await settle(() => button("Cancel").click());
		expect(onOpenChange).not.toHaveBeenCalled();
		await settle(() => button("Keep editing").click());
		expect(reference.value).toBe("transfer-345");
		await settle(() => button("Cancel").click());
		await settle(() => button("Discard changes").click());
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("creates a KES 1,500 M-PESA refund as PENDING and starts it through the process call", async () => {
		const requests = stubLane(detail());
		await mount(
			<RefundCreateSheet
				paymentIntentId={INTENT_ID}
				currency="KES"
				target={MPESA}
				existingRefunds={[]}
				open
				onOpenChange={() => {}}
				onRecorded={() => {}}
			/>,
		);

		expect(inputLabelled("Amount").value).toBe("1500");
		await settle(() => button("Start refund").click());
		await settle(() => {});

		const base = connectorBaseUrl(4983);
		expect(requests.map((request) => request.url)).toEqual([
			`${base}/api/studio/domain/refunds`,
			`${base}/api/studio/domain/refunds/${REFUND_ID}/process`,
		]);
		expect(requests[0]?.body).toMatchObject({
			paymentIntentId: INTENT_ID,
			mode: "provider",
			amount: 150_000,
		});
	});

	it("uses the payment currency for full refunds, partial steps and repeat checks", () => {
		const target: RefundTarget = {
			partialRefunds: true,
			externalReversal: false,
			mode: "provider",
			network: null,
			networkName: null,
			payer: null,
			step: 5,
			refundable: 1_234,
		};
		const context = {
			paymentIntentId: INTENT_ID,
			currency: "KWD",
			target,
			existingRefunds: [summary({ amount: 1_230, currency: "KWD" })],
		};
		const values = emptyRefundForm(target, "KWD");
		expect(values.amount).toBe("1.234");
		expect(validateRefundForm(values, context)).toMatchObject({
			state: "ready",
			input: { amount: 1234 },
		});
		expect(
			validateRefundForm({ ...values, amount: "1.231" }, context),
		).toMatchObject({
			state: "invalid",
			errors: { amount: expect.stringContaining("multiple") },
		});
		const strict = { ...target, strictStep: true as const };
		expect(emptyRefundForm(strict, "KWD").amount).toBe("");
		expect(
			validateRefundForm(values, { ...context, target: strict }),
		).toMatchObject({
			state: "invalid",
			errors: { amount: expect.stringContaining("multiple") },
		});
		const partial = { ...values, amount: "1.230" };
		expect(validateRefundForm(partial, context)).toMatchObject({
			state: "invalid",
			errors: { repeatChecked: expect.any(String) },
		});
		expect(
			validateRefundForm({ ...partial, repeatChecked: true }, context),
		).toMatchObject({ state: "ready", input: { amount: 1230 } });
	});

	it("leaves the refund blank and refuses to submit an unknown currency", () => {
		const values = emptyRefundForm(MPESA, "ZZZ");
		expect(values.amount).toBe("");
		expect(
			validateRefundForm(
				{ ...values, amount: "1500" },
				{
					paymentIntentId: INTENT_ID,
					target: MPESA,
					currency: "ZZZ",
					existingRefunds: [],
				},
			),
		).toMatchObject({
			state: "invalid",
			errors: { amount: expect.any(String) },
		});
	});

	it("rejects partial amounts on full-only targets and forged changes of mode", () => {
		const context = {
			paymentIntentId: INTENT_ID,
			currency: "KES",
			target: { ...MPESA, partialRefunds: false, externalReversal: false },
			existingRefunds: [],
		};
		const values = emptyRefundForm(context.target, "KES");
		expect(
			validateRefundForm({ ...values, amount: "100" }, context).state,
		).toBe("invalid");
		expect(
			validateRefundForm(
				{
					...values,
					mode: "external_reversal",
					providerReference: "123",
					actor: "Admin",
				},
				context,
			).state,
		).toBe("invalid");
		expect(validateRefundForm(values, context).state).toBe("ready");
	});

	it("refuses a partial M-PESA amount off the asset's step and accepts the full remaining amount", () => {
		const context = {
			paymentIntentId: INTENT_ID,
			currency: "KES",
			target: MPESA,
			existingRefunds: [],
		};
		const off = validateRefundForm(
			form({ mode: "provider", amount: "700.50", reason: "", actor: "" }),
			context,
		);
		expect(off.state).toBe("invalid");
		if (off.state === "invalid") {
			expect(off.errors.amount).toContain("multiple of");
		}
		expect(
			validateRefundForm(
				form({ mode: "provider", amount: "1500", reason: "", actor: "" }),
				context,
			).state,
		).toBe("ready");
	});

	it("flags an oversized description and destination together", () => {
		const context = {
			paymentIntentId: INTENT_ID,
			currency: "USD",
			target: USDC,
			existingRefunds: [],
		};
		expect(
			validateRefundForm(
				form({ description: "a".repeat(501), destination: "b".repeat(256) }),
				context,
			),
		).toMatchObject({
			state: "invalid",
			errors: {
				description: expect.any(String),
				destination: expect.any(String),
			},
		});
	});

	it("blocks a USD recorded refund to an address other than the payer until the override is ticked", async () => {
		const context = {
			paymentIntentId: INTENT_ID,
			currency: "USD",
			target: USDC,
			existingRefunds: [],
		};
		const blocked = validateRefundForm(form({ destination: OTHER }), context);
		expect(blocked.state).toBe("invalid");
		if (blocked.state === "invalid") {
			expect(blocked.errors.destinationOverride).toBeDefined();
		}
		const allowed = validateRefundForm(
			form({ destination: OTHER, destinationOverride: true }),
			context,
		);
		expect(allowed.state).toBe("ready");
		if (allowed.state === "ready") {
			expect(allowed.input.amount).toBeUndefined();
			expect(allowed.input).toMatchObject({
				mode: "recorded",
				destination: OTHER,
				destinationOverride: true,
				actor: "ops-wanjiku",
				reason: "REQUESTED_BY_CUSTOMER",
			});
		}
		const toPayer = validateRefundForm(form(), context);
		expect(toPayer.state).toBe("ready");
		if (toPayer.state === "ready") {
			expect(toPayer.input.destinationOverride).toBeUndefined();
		}

		const requests = stubLane(detail());
		await mount(
			<RefundCreateSheet
				paymentIntentId={INTENT_ID}
				currency="USD"
				target={USDC}
				existingRefunds={[]}
				open
				onOpenChange={() => {}}
				onRecorded={() => {}}
			/>,
		);
		expect(document.body.textContent).toContain(PAYER);
		expect(document.body.textContent).toContain(EXCHANGE_WARNING);
		expect(inputLabelled("Amount").readOnly).toBe(true);
		expect(inputLabelled("Amount").value).toBe("Full remaining balance");
		const destination = inputLabelled("Destination address");
		expect(destination.value).toBe("");
		await type(destination, OTHER);
		await type(inputLabelled("Operator name"), "ops-wanjiku");
		await settle(() => button("Create refund").click());

		expect(document.body.textContent).toContain(
			"Tick this to send the refund to an address other than the one that paid.",
		);
		expect(requests).toHaveLength(0);
		const override = checkbox(
			"Send to an address other than the one that paid",
		);
		await settle(() => override.click());
		await type(destination, OTHER + "1");
		await settle(() => button("Create refund").click());
		expect(document.body.textContent).toContain(
			"Tick this to send the refund to an address other than the one that paid.",
		);
		expect(requests).toHaveLength(0);
	});

	it("lists look-alike refunds that are not FAILED or CANCELED and blocks submit until they are ticked as checked", async () => {
		const same = summary({ id: REFUND_ID, status: "SUCCEEDED" });
		const failed = summary({
			id: "ref_0199a0a0-0000-7000-8000-000000000099",
			status: "FAILED",
		});
		const canceled = summary({
			id: "ref_0199a0a0-0000-7000-8000-000000000098",
			status: "CANCELED",
		});
		expect(
			lookAlikeRefunds(form({ mode: "provider", amount: "1500" }), {
				currency: "KES",
				existingRefunds: [same, failed, canceled],
			}).map((refund) => refund.id),
		).toEqual([REFUND_ID]);
		expect(
			lookAlikeRefunds(form({ amount: "7.75", destination: OTHER }), {
				currency: "USD",
				existingRefunds: [
					summary({
						amount: 775,
						currency: "USD",
						destination: OTHER,
						status: "CANCELED",
					}),
				],
			}),
		).toEqual([]);
		expect(
			lookAlikeRefunds(form({ amount: "7.75", destination: OTHER }), {
				currency: "USD",
				existingRefunds: [
					summary({ amount: 775, currency: "USD", destination: PAYER }),
				],
			}),
		).toEqual([]);

		const requests = stubLane(detail());
		await mount(
			<RefundCreateSheet
				paymentIntentId={INTENT_ID}
				currency="KES"
				target={{ ...MPESA, refundable: 150_000 }}
				existingRefunds={[same, failed]}
				open
				onOpenChange={() => {}}
				onRecorded={() => {}}
			/>,
		);
		expect(document.body.textContent).toContain("Possible repeat");
		expect(
			document.querySelector(
				'[aria-label="Refunds like this one"] [data-tone="positive"]',
			)?.textContent,
		).toBe("Succeeded");
		await settle(() => button("Start refund").click());
		expect(document.body.textContent).toContain(
			"Tick this after checking the refunds above.",
		);
		expect(requests).toHaveLength(0);

		await settle(() =>
			checkbox("I checked these refunds and this is a new refund").click(),
		);
		await settle(() => button("Start refund").click());
		await settle(() => {});
		expect(requests[0]?.url).toContain("/api/studio/domain/refunds");
	});
});
