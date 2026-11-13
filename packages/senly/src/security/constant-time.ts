import { createHash, timingSafeEqual } from "node:crypto";

export const constantTimeEqual = (provided: string, expected: string) =>
	timingSafeEqual(
		createHash("sha256").update(provided).digest(),
		createHash("sha256").update(expected).digest(),
	);
