// @vitest-environment happy-dom
import type { SenlyOptions } from "@senly/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ConnectorClient, Handshake } from "../src/lib/connector";
import { capturePairing } from "../src/lib/pairing";
import {
	ConfirmDeleteDialog,
	CustomerCreateDialog,
} from "../src/routes/customers/write";
import { EnqueueJobSheet } from "../src/routes/jobs/enqueue";
import { ProductCreateDialog } from "../src/routes/products/write";
import { TestClockCreateSheet } from "../src/routes/test-clocks/write";
import { ConnectionContext } from "../src/shell/connection";
import { SessionProvider } from "../src/shell/session";

const HANDSHAKE: Handshake = {
	connectorVersion: "1.0.0",
	protocolVersion: "1.0",
	apiVersion: "2026-11-26" satisfies SenlyOptions["version"],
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

const CUSTOMER = {
	id: "cus_40010000-000d-4000-8000-0000000f424d",
	email: "wanjiru@mailbox.test",
	phoneNumber: null,
	firstName: "Wanjiru",
	lastName: null,
	externalId: null,
	createdAt: "2026-09-01T09:00:00.000Z",
};

const PRODUCT = {
	id: "prod_40010000-000d-4000-8000-00000000b001",
	name: "Maasai shuka",
	description: null,
	type: "good",
	active: true,
	defaultPrice: null,
	createdAt: "2026-09-01T09:00:00.000Z",
};

const TEST_CLOCK = {
	id: "clock_40010000-000d-4000-8000-00000000c001",
	name: "Renewal run",
	frozenTime: "2026-09-01T09:00:00.000Z",
	status: "READY",
	advanceTarget: null,
	failure: null,
	createdAt: "2026-09-01T09:00:00.000Z",
};

type Sheet = ComponentType<{
	open: boolean;
	onOpenChange: (open: boolean) => void;
}>;

let root: Root | null = null;
let setOpen: (open: boolean) => void = () => {};
let history = createMemoryHistory();

const Host = ({ Dialog }: { Dialog: Sheet }) => {
	const [open, set] = useState(false);
	setOpen = set;
	return <Dialog open={open} onOpenChange={set} />;
};

const mount = async (
	Dialog: Sheet,
	queryClient = new QueryClient(),
): Promise<void> => {
	history = createMemoryHistory();
	const router = createRouter({ routeTree: createRootRoute(), history });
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
							<Host Dialog={Dialog} />
						</ConnectionContext.Provider>
					</SessionProvider>
				</QueryClientProvider>
			</RouterContextProvider>,
		);
	});
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const answer = (body: JsonValue, status = 201): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const stubRoutes = (routes: Record<string, Promise<Response>>): void => {
	vi.stubGlobal("fetch", (url: string) => {
		const path = Object.keys(routes).find((route) => url.endsWith(route));
		const response = path === undefined ? undefined : routes[path];
		return (
			response?.then((answered) => answered.clone()) ??
			Promise.reject(new Error(`unexpected request to ${url}`))
		);
	});
};

const stubCreate = (response: Promise<Response>): void =>
	stubRoutes({ "/api/studio/domain/customers": response });

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

const open = async (next: boolean) => {
	await act(async () => setOpen(next));
	await settle();
};

const button = (label: string): HTMLButtonElement => {
	const found = [...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (found === undefined) throw new Error(`no ${label} button`);
	return found;
};

const click = async (label: string) => {
	await act(async () => button(label).click());
	await settle();
};

const type = async (name: string, value: string) => {
	const input = document.querySelector<HTMLInputElement>(`[name="${name}"]`);
	if (input === null) throw new Error(`no ${name} field`);
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
};

const fillCustomer = async () => {
	await type("first_name", "Wanjiru");
	await type("email", CUSTOMER.email);
};

const invalidFields = (): number =>
	document.querySelectorAll('[aria-invalid="true"]').length;

const pick = async (trigger: string, option: string) => {
	const opener = document.querySelector<HTMLElement>(
		`[aria-label="${trigger}"]`,
	);
	if (opener === null) throw new Error(`no ${trigger} select`);
	await act(async () => opener.click());
	await settle();
	const choice = [...document.querySelectorAll('[role="option"]')].find(
		(candidate) => candidate.textContent?.includes(option),
	);
	if (!(choice instanceof HTMLElement)) throw new Error(`no ${option} option`);
	await act(async () => choice.click());
	await settle();
};

const check = async (label: string) => {
	const box = [...document.querySelectorAll("label")]
		.find((candidate) => candidate.textContent?.trim() === label)
		?.querySelector<HTMLInputElement>('input[type="checkbox"]');
	if (box === null || box === undefined) throw new Error(`no ${label} box`);
	await act(async () => box.click());
	await settle();
};

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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
	await act(async () => root?.unmount());
	root = null;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe("write sheets", () => {
	it("does not open the new customer after the sheet was closed mid-save", async () => {
		const { promise, resolve } = Promise.withResolvers<Response>();
		stubCreate(promise);
		await mount(CustomerCreateDialog);
		await open(true);
		await fillCustomer();
		await click("Create customer");
		await open(false);
		await act(async () => resolve(answer(CUSTOMER)));
		await settle();
		expect(history.location.pathname).toBe("/");
	});

	it("opens the new customer when the save finishes with the sheet open", async () => {
		stubCreate(Promise.resolve(answer(CUSTOMER)));
		await mount(CustomerCreateDialog);
		await open(true);
		await fillCustomer();
		await click("Create customer");
		await settle();
		expect(history.location.pathname).toBe(`/customers/${CUSTOMER.id}`);
	});

	it("drops validation errors when a clean customer sheet closes", async () => {
		await mount(CustomerCreateDialog);
		await open(true);
		await click("Create customer");
		expect(invalidFields()).toBeGreaterThan(0);
		await click("Cancel");
		await open(true);
		expect(invalidFields()).toBe(0);
	});

	it("lets go of a failed first-price request when the product sheet reopens", async () => {
		stubRoutes({
			"/api/studio/domain/products": Promise.resolve(answer(PRODUCT)),
			"/api/studio/domain/prices": Promise.resolve(
				answer({ code: "invalid_input", message: "Tier 1 is invalid." }, 400),
			),
		});
		const queryClient = new QueryClient({
			defaultOptions: { mutations: { gcTime: 0 } },
		});
		const failed = () =>
			queryClient
				.getMutationCache()
				.getAll()
				.filter((mutation) => mutation.state.status === "error").length;
		await mount(ProductCreateDialog, queryClient);
		await open(true);
		await type("name", PRODUCT.name);
		await check("Add a first price");
		await pick("Currency", "KES");
		await pick("Pricing model", "Graduated");
		await type("tierRows.0.unitAmount", "10");
		await click("Create product");
		await settle();
		expect(history.location.pathname).toBe(`/products/${PRODUCT.id}`);
		expect(failed()).toBe(1);

		await open(true);
		await settle();
		expect(failed()).toBe(0);
	});

	it("does not open the new test clock after the sheet was closed mid-save", async () => {
		const { promise, resolve } = Promise.withResolvers<Response>();
		stubRoutes({ "/api/studio/domain/test-clocks": promise });
		await mount(TestClockCreateSheet);
		await open(true);
		await type("name", TEST_CLOCK.name);
		await click("Create test clock");
		await open(false);
		await act(async () => resolve(answer(TEST_CLOCK)));
		await settle();
		expect(history.location.pathname).toBe("/");
	});

	it("opens the new test clock when the save finishes with the sheet open", async () => {
		stubRoutes({
			"/api/studio/domain/test-clocks": Promise.resolve(answer(TEST_CLOCK)),
		});
		await mount(TestClockCreateSheet);
		await open(true);
		await type("name", TEST_CLOCK.name);
		await click("Create test clock");
		await settle();
		expect(history.location.pathname).toBe(`/test-clocks/${TEST_CLOCK.id}`);
	});

	it("asks before discarding a typed test clock name and clears it after the discard", async () => {
		await mount(TestClockCreateSheet);
		await open(true);
		await type("name", TEST_CLOCK.name);
		await click("Cancel");
		await click("Discard changes");
		await open(true);
		expect(
			document.querySelector<HTMLInputElement>('[name="name"]')?.value,
		).toBe("");
	});

	it("asks before discarding a typed job name", async () => {
		const EnqueueHost: Sheet = ({ open: shown, onOpenChange }) => (
			<EnqueueJobSheet
				open={shown}
				onOpenChange={onOpenChange}
				draft={undefined}
			/>
		);
		stubRoutes({});
		await mount(EnqueueHost);
		await open(true);
		await type("name", "send-receipt");
		await click("Cancel");
		await click("Keep editing");
		expect(
			document.querySelector<HTMLInputElement>('[name="name"]')?.value,
		).toBe("send-receipt");
	});

	it("keeps the delete button disabled until the confirmation matches", async () => {
		const deleted: string[] = [];
		const DeleteHost: Sheet = ({ open: shown, onOpenChange }) => (
			<ConfirmDeleteDialog
				open={shown}
				onOpenChange={onOpenChange}
				title="Delete this customer?"
				description="Marks the customer deleted."
				target={CUSTOMER.email}
				action="Delete customer"
				pending={false}
				onDelete={() => deleted.push(CUSTOMER.email)}
			/>
		);
		await mount(DeleteHost);
		await open(true);
		expect(button("Delete customer").disabled).toBe(true);
		await type("confirmation", "wanjiru@");
		expect(button("Delete customer").disabled).toBe(true);
		await type("confirmation", CUSTOMER.email);
		expect(button("Delete customer").disabled).toBe(false);
		await click("Delete customer");
		expect(deleted).toEqual([CUSTOMER.email]);
	});
});
