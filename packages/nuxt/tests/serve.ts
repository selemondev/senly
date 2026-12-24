import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestDatabase } from "../../senly/tests/support/pg-harness";
import { createTestRedis } from "../../senly/tests/support/redis-harness";
import { startSandbox } from "./sandbox";

const port = process.argv[2];
const origin = `http://127.0.0.1:${port}`;
const database = await createTestDatabase();
try {
	const redis = await createTestRedis();
	let sandbox: Awaited<ReturnType<typeof startSandbox>> | undefined;
	let output: string | undefined;
	try {
		output = await mkdtemp(join(tmpdir(), "senly-nuxt-e2e-"));
		await cp("playground/.output", output, {
			recursive: true,
			verbatimSymlinks: true,
		});
		sandbox = await startSandbox(database, origin);
		const billingEnv = {
			DATABASE_URL: database.connectionString,
			REDIS_URL: `redis://${redis.host}:${redis.port}`,
			SENLY_SECRET: randomBytes(32).toString("hex"),
			SENLY_URL: origin,
			...sandbox.env,
		};
		Object.assign(process.env, billingEnv);
		const server = Bun.spawn(["node", "server/index.mjs"], {
			cwd: output,
			env: {
				PATH: process.env.PATH,
				HOST: "127.0.0.1",
				PORT: port,
				...billingEnv,
			},
			stdout: "inherit",
			stderr: "inherit",
		});
		for (const signal of ["SIGINT", "SIGTERM"] as const) {
			process.once(signal, () => server.kill());
		}
		process.exitCode = await server.exited;
	} finally {
		await Promise.all([
			sandbox?.close(),
			redis.teardown(),
			output && rm(output, { recursive: true, force: true }),
		]);
	}
} finally {
	await database.teardown();
}
