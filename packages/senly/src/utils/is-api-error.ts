import { ApiError } from "@senly/errors";
import { APIError as BaseAPIError } from "better-call";
import * as z from "zod";

type APIErrorWithHeaders = {
	statusCode: number;
	headers?: HeadersInit;
};

const statusCodeSchema = z.object({ statusCode: z.number() });
const namedApiErrorSchema = z.object({
	name: z.literal("APIError"),
	statusCode: z.number(),
});

export const isAPIErrorWithHeaders = (e: unknown): e is APIErrorWithHeaders => {
	if (e instanceof BaseAPIError || e instanceof ApiError) {
		return statusCodeSchema.safeParse(e).success;
	}
	return namedApiErrorSchema.safeParse(e).success;
};
