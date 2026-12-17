import { afterEach, describe, expect, it, vi } from "vitest";

import { createSseResponse } from "@/core/api/utils/sse";

const BUN_DEFAULT_IDLE_TIMEOUT_MS = 10_000;

describe("createSseResponse", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("writes a keepalive before Bun's default idle timeout closes the stream", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const response = createSseResponse(() => undefined);
		if (!response.body) throw new Error("response has no body");
		const reader = response.body.getReader();

		const next = reader.read();
		vi.advanceTimersByTime(BUN_DEFAULT_IDLE_TIMEOUT_MS / 2);
		const read = await Promise.race([next, Promise.resolve(null)]);
		await reader.cancel();

		expect(new TextDecoder().decode(read?.value)).toMatch(
			/^: keepalive \d+\n\n$/,
		);
	});
});
