import { describe, expect, it } from "vitest";

import type { EmailDeliveryError } from "../src/index.js";
import { SenlyError } from "../src/index.js";
import {
	createEmailAdapterError,
	normalizeSendParams,
	parseSenderAddress,
	validateEmailAdapterOptions,
} from "../src/utils.js";

describe("email adapter utilities", () => {
	it("normalizes recipients and required message fields", () => {
		expect(
			normalizeSendParams("Test", {
				to: [" first@example.test ", "", "second@example.test"],
				subject: " Subject ",
				html: "<p>Message</p>",
				text: "Message",
				cc: [" copy@example.test "],
				bcc: [],
			}),
		).toEqual({
			to: ["first@example.test", "second@example.test"],
			subject: "Subject",
			html: "<p>Message</p>",
			text: "Message",
			cc: ["copy@example.test"],
			bcc: undefined,
			replyTo: undefined,
		});
	});

	it("accepts a brand with an https logo and rejects other logo addresses", () => {
		expect(() =>
			validateEmailAdapterOptions("Test", {
				from: "billing@example.test",
				brand: { name: "Acme", logoUrl: "https://acme.test/logo.png" },
			}),
		).not.toThrow();
		expect(() =>
			validateEmailAdapterOptions("Test", {
				from: "billing@example.test",
				brand: { name: "Acme", logoUrl: "http://acme.test/logo.png" },
			}),
		).toThrow("brand.logoUrl");
		expect(() =>
			validateEmailAdapterOptions("Test", {
				from: "billing@example.test",
				brand: { name: " " },
			}),
		).toThrow("brand.name");
	});

	it("rejects missing sender, recipients, and content", () => {
		expect(() =>
			validateEmailAdapterOptions("Test", { from: "", brand: undefined }),
		).toThrow(SenlyError);
		expect(() =>
			normalizeSendParams("Test", {
				to: [],
				subject: "Subject",
				html: "<p>Message</p>",
				text: "Message",
			}),
		).toThrow("Test email adapter requires to");
		expect(() =>
			normalizeSendParams("Test", {
				to: "customer@example.test",
				subject: "Subject",
				html: "<p>Message</p>",
				text: "",
			}),
		).toThrow("Test email adapter requires text");
	});

	it("parses named and unnamed sender addresses", () => {
		expect(parseSenderAddress("Billing <billing@example.test>")).toEqual({
			name: "Billing",
			email: "billing@example.test",
		});
		expect(parseSenderAddress("billing@example.test")).toEqual({
			name: "",
			email: "billing@example.test",
		});
	});

	it("wraps provider failures with retry metadata", () => {
		expect(() =>
			createEmailAdapterError("test", new Error("failed"), false),
		).toThrow(
			expect.objectContaining({
				message: "failed",
				provider: "test",
				retryable: false,
			} satisfies Partial<EmailDeliveryError>),
		);
		expect(() =>
			createEmailAdapterError("test", new SenlyError("invalid")),
		).toThrow(
			expect.objectContaining({
				message: "invalid",
				provider: "test",
				retryable: false,
			} satisfies Partial<EmailDeliveryError>),
		);
	});
});
