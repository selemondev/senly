import { ApiError } from "@senly/errors";
import { defineTable } from "@senly/schema";
import { Currency } from "@senly/shared";
import { sign } from "@senly/webhooks";
import { describe, expect, it } from "vitest";

import {
	createSenly,
	createSenlyEndpoint,
	defineSenlyPlugin,
	errors,
	schema,
	shared,
	webhooks,
} from "../src/index.js";

describe("senly package facade", () => {
	it("exposes the errors package", () => {
		expect(errors.ApiError).toBe(ApiError);
	});

	it("exposes the schema package", () => {
		expect(schema.defineTable).toBe(defineTable);
	});

	it("exposes the shared domain package", () => {
		expect(shared.Currency).toBe(Currency);
	});

	it("exposes the webhooks package", () => {
		expect(webhooks.sign).toBe(sign);
	});

	it("exposes the SDK entry point", () => {
		expect(createSenly).toBeInstanceOf(Function);
		expect(createSenlyEndpoint).toBeInstanceOf(Function);
	});

	it("exposes the plugin-authoring toolkit", () => {
		expect(defineSenlyPlugin).toBeInstanceOf(Function);
	});
});
