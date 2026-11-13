import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";

const packageRoot = resolve(__dirname, "../../..");

it("keeps relay-worker.generated.ts equal to a fresh bundle of worker/relay.ts", async () => {
	const run = promisify(execFile)(
		"bun",
		["scripts/build-relay-worker.ts", "--check"],
		{
			cwd: packageRoot,
		},
	);

	await expect(run).resolves.toBeDefined();
}, 60_000);
