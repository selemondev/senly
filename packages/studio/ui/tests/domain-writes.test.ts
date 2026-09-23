import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { explainDomainError } from "../src/lib/domain-errors";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the writes never handshake")),
};

const ID = "cus_40010000-000d-4000-8000-0000000f424d";

const CUSTOMER = {
	id: ID,
	email: "ruth.tumbo37@mailbox.test",
	phoneNumber: null,
	firstName: "Ruth",
	lastName: "Tumbo",
	externalId: null,
	createdAt: "2026-09-01T09:00:00.000Z",
};

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** Stands in for the network and keeps the one request the call made. */
const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

/**
 * The one request the call made. Absent means the client never reached fetch,
 * which would otherwise read as a passing assertion against `undefined`.
 */
const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined)
		throw new Error("the domain client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client writes", () => {
	it("posts a create to the customers route and parses its 201", async () => {
		// 201, not 200 — the client branches on `response.ok`, and this is the
		// case that proves it, because keying on 200 would break create alone.
		const calls = stubFetch(answer(CUSTOMER, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.createCustomer({ first_name: "Ruth", email: "ruth@mailbox.test" }),
		).resolves.toMatchObject({ id: ID, firstName: "Ruth" });

		const [url, init] = onlyCall(calls);
		expect(url).toBe("http://127.0.0.1:4983/api/studio/domain/customers");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual({
			first_name: "Ruth",
			email: "ruth@mailbox.test",
		});
	});

	it("sends an update as PUT to the customer's own path", async () => {
		// PUT, not PATCH: the lane mirrors the verb of the callable it delegates
		// to (`PUT /customers/:id`), so studio and the API cannot disagree.
		const calls = stubFetch(answer({ ...CUSTOMER, firstName: "Ruthie" }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.updateCustomer(ID, { first_name: "Ruthie" }),
		).resolves.toMatchObject({ firstName: "Ruthie" });

		const [url, init] = onlyCall(calls);
		expect(url).toBe(`http://127.0.0.1:4983/api/studio/domain/customers/${ID}`);
		expect(init.method).toBe("PUT");
		expect(JSON.parse(String(init.body))).toEqual({ first_name: "Ruthie" });
	});

	it("sends a delete with no body and no content type", async () => {
		const calls = stubFetch(answer({ id: ID, deleted: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.deleteCustomer(ID)).resolves.toEqual({
			id: ID,
			deleted: true,
		});

		const [, init] = onlyCall(calls);
		expect(init.method).toBe("DELETE");
		expect(init.body).toBeUndefined();
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});

	it("turns a refused write into a DomainLaneError carrying the wire code", async () => {
		stubFetch(
			answer(
				{ code: "read_only", message: "this connector is read-only." },
				403,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.createCustomer({ first_name: "Ruth", email: "ruth@mailbox.test" })
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "read_only", status: 403 });
	});

	it("keeps a refused origin a connector error, not a lane error", async () => {
		// The origin guard answers `{ error }`, the lane answers `{ code,
		// message }`. The envelope is what tells them apart — both are 403.
		stubFetch(answer({ error: "origin not allowed" }, 403));
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.deleteCustomer(ID)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "forbidden" });
	});

	it("keeps a rejected body distinct from a read-only connector", async () => {
		stubFetch(
			answer(
				{
					code: "invalid_input",
					message: "email: Enter a valid email address",
				},
				400,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.createCustomer({ first_name: "Ruth", email: "nope" })
			.catch((thrown: unknown) => thrown);

		expect(error).toMatchObject({ code: "invalid_input", status: 400 });
		expect(explainDomainError(error as Error).title).not.toBe(
			explainDomainError(new DomainLaneError("read_only", "read-only.", 403))
				.title,
		);
	});
});

describe("explainDomainError", () => {
	it("shows whatever actionable sentence the lane sent with invalid_input", () => {
		// Two sources, one code: the lane's own "<field>: <zod message>" when
		// the payload never reached the instance, and the API's own 4xx
		// sentence when it did — which is how a duplicate email arrives.
		expect(
			explainDomainError(
				new DomainLaneError(
					"invalid_input",
					"email: Enter a valid email address",
					400,
				),
			).body,
		).toBe("email: Enter a valid email address");
		expect(
			explainDomainError(
				new DomainLaneError(
					"invalid_input",
					"Customer with this email already exists",
					400,
				),
			).body,
		).toBe("Customer with this email already exists");
	});

	it("never repeats a failed write's own message back to the reader", () => {
		// Same discipline the lane's reads already keep: the driver's sentence
		// goes to the connector's output, not to the screen.
		expect(
			explainDomainError(
				new DomainLaneError(
					"write_failed",
					'duplicate key value violates unique constraint "customer_email_idx"',
					500,
				),
			).body,
		).not.toContain("customer_email_idx");
	});
});
