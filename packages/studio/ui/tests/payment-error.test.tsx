import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PaymentError } from "../../src/lanes/domain/contract";
import {
	agentRetryLabel,
	failureTitle,
	PaymentErrorFields,
} from "../src/components/payment-error";

const REGISTRY_ERROR: PaymentError = {
	code: "insufficient_funds",
	message: "The customer's M-PESA balance was too low for this payment.",
	action: "Offer a new payment once the buyer has topped up M-PESA.",
	customerMessage:
		"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
	providerCode: "1",
	url: "https://senly.app/docs/errors/insufficient-funds",
	agent: {
		retry: "new_payment",
		waitSeconds: null,
		needsCustomer: true,
		instruction: "Create a new payment intent once the buyer is ready.",
	},
};

const LEGACY_ERROR: PaymentError = {
	code: "provider_declined",
	message: "The subscriber has insufficient funds.",
	action: null,
	customerMessage: "The payment did not go through. Try again.",
	providerCode: null,
	url: null,
	agent: null,
};

const markup = (error: PaymentError): string =>
	renderToStaticMarkup(<PaymentErrorFields error={error} />).replaceAll(
		"&#x27;",
		"'",
	);

const labels = (html: string): string[] =>
	[...html.matchAll(/class="domain-field__label">([^<]+)</g)].map(
		(match) => match[1] ?? "",
	);

describe("PaymentErrorFields", () => {
	it("shows every part of a structured error", () => {
		const html = markup(REGISTRY_ERROR);

		expect(labels(html)).toEqual([
			"Code",
			"Provider code",
			"Agent retry",
			"Docs",
			"Message",
			"Action",
			"Shown to the buyer",
			"Agent instruction",
		]);
		expect(html).toContain(
			'class="domain-field__value domain-field__value--mono" translate="no">insufficient_funds<',
		);
		expect(html).toContain(REGISTRY_ERROR.message);
		expect(html).toContain(REGISTRY_ERROR.action);
		expect(html).toContain(REGISTRY_ERROR.customerMessage);
		expect(html).toContain("Start a new payment");
		expect(html).toContain(REGISTRY_ERROR.agent?.instruction);
		expect(html).toContain(
			'href="https://senly.app/docs/errors/insufficient-funds"',
		);
		expect(html).toContain("Read the insufficient_funds docs");
	});

	it("shows an older error's code and message with no empty labels", () => {
		const html = markup(LEGACY_ERROR);

		expect(labels(html)).toEqual(["Code", "Message", "Shown to the buyer"]);
		expect(html).not.toContain("—");
		expect(html).not.toContain("href=");
	});
});

describe("agentRetryLabel", () => {
	it("names each retry rule", () => {
		const agent = { waitSeconds: null, needsCustomer: false, instruction: "x" };
		expect(agentRetryLabel({ ...agent, retry: "same_request" })).toBe(
			"Retry the same request",
		);
		expect(agentRetryLabel({ ...agent, retry: "new_payment" })).toBe(
			"Start a new payment",
		);
		expect(agentRetryLabel({ ...agent, retry: "none" })).toBe("Do not retry");
		expect(
			agentRetryLabel({ ...agent, retry: "after_wait", waitSeconds: 60 }),
		).toBe("Retry after 60 seconds");
		expect(agentRetryLabel({ ...agent, retry: "after_wait" })).toBe(
			"Retry after a wait",
		);
	});
});

describe("failureTitle", () => {
	it("joins the code and the message for a status tooltip", () => {
		expect(failureTitle("insufficient_funds", "Balance too low.")).toBe(
			"insufficient_funds: Balance too low.",
		);
		expect(failureTitle(null, "Balance too low.")).toBe("Balance too low.");
		expect(failureTitle("insufficient_funds", null)).toBe("insufficient_funds");
		expect(failureTitle(null, null)).toBeUndefined();
	});
});
