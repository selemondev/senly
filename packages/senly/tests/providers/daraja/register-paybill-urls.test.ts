import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	PaybillUrlError,
	registerPaybillUrls,
} from "@/core/providers/daraja/register-paybill-urls";

const BASE = {
	baseURL: "https://shop.example.co.ke",
	basePath: "/api/billing",
};

type Call = {
	response_type: string;
	confirmation_url: string;
	validation_url: string;
};

const clientThatAnswers = (calls: Call[]) => ({
	registerC2BUrls: async (request: Call) => {
		calls.push(request);
		return {
			OriginatorCoversationID: "orig_1",
			ResponseCode: "0",
			ResponseDescription: "Success",
		};
	},
});

const savedShortCode = process.env.DARAJA_BUSINESS_SHORT_CODE;

beforeEach(() => {
	process.env.DARAJA_BUSINESS_SHORT_CODE = "600000";
});

afterEach(() => {
	if (savedShortCode === undefined)
		delete process.env.DARAJA_BUSINESS_SHORT_CODE;
	else process.env.DARAJA_BUSINESS_SHORT_CODE = savedShortCode;
});

describe("registerPaybillUrls", () => {
	it("registers both URLs under the app's base path and returns M-PESA's answer", async () => {
		const calls: Call[] = [];

		const result = await registerPaybillUrls({
			options: BASE,
			responseType: "Completed",
			client: clientThatAnswers(calls),
		});

		expect(calls).toEqual([
			{
				response_type: "Completed",
				confirmation_url:
					"https://shop.example.co.ke/api/billing/providers/daraja/c2b/confirmation",
				validation_url:
					"https://shop.example.co.ke/api/billing/providers/daraja/c2b/validation",
			},
		]);
		expect(result).toEqual({
			status: "registered",
			short_code: "600000",
			response_type: "Completed",
			confirmation_url: calls[0]?.confirmation_url,
			validation_url: calls[0]?.validation_url,
			response_code: "0",
			response_description: "Success",
		});
	});

	it("sends the Cancelled response type when asked", async () => {
		const calls: Call[] = [];

		await registerPaybillUrls({
			options: BASE,
			responseType: "Cancelled",
			client: clientThatAnswers(calls),
		});

		expect(calls[0]?.response_type).toBe("Cancelled");
	});

	it("reports a repeat registration as already registered", async () => {
		const result = await registerPaybillUrls({
			options: BASE,
			responseType: "Completed",
			client: {
				registerC2BUrls: async () => {
					throw new ApiError(
						"Urls are already registered",
						"urls_already_registered",
						500,
					);
				},
			},
		});

		expect(result).toMatchObject({
			status: "already_registered",
			short_code: "600000",
			response_code: null,
			response_description: null,
		});
	});

	it("passes any other Daraja error on", async () => {
		const failure = new ApiError("Invalid Access Token", "invalid_token", 401);

		await expect(
			registerPaybillUrls({
				options: BASE,
				responseType: "Completed",
				client: {
					registerC2BUrls: async () => {
						throw failure;
					},
				},
			}),
		).rejects.toBe(failure);
	});

	it.each([
		["a localhost address", { baseURL: "https://localhost:3000" }],
		["a loopback address", { baseURL: "https://127.0.0.1:3000" }],
		["an http address", { baseURL: "http://shop.example.co.ke" }],
	])("refuses %s and names the address", async (_name, options) => {
		const calls: Call[] = [];

		await expect(
			registerPaybillUrls({
				options,
				responseType: "Completed",
				client: clientThatAnswers(calls),
			}),
		).rejects.toThrow(PaybillUrlError);
		expect(calls).toHaveLength(0);
	});
});
