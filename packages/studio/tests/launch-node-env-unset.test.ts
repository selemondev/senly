import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { launchStudio, parseStudioFlags } from "../src/server/launch";

const sandboxes: string[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(
		sandboxes
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("launchStudio without NODE_ENV", () => {
	it("serves a read-only Studio when NODE_ENV is unset, the setting core runs against production Daraja", async () => {
		const dir = join(
			tmpdir(),
			`senly-studio-env-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		sandboxes.push(dir);
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "unset-env", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts", "--no-open"]),
			cwd: dir,
			env: {},
			pickPort: async () => 24992,
			openBrowser: async () => {},
			recordLaunch: async () => {},
		});
		try {
			const token = new URLSearchParams(
				session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
			).get("token");
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			// SAFETY: the handshake route answers the HandshakeInfo JSON object, whose fields are all optional here.
			const envelope = (await served.json()) as {
				readOnly?: boolean;
				environment?: string;
			};
			expect(envelope).toMatchObject({ readOnly: true });
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}
	});

	it("opens a read-only Studio on a real createSenly billing file when NODE_ENV is unset", async () => {
		const dir = join(
			import.meta.dirname,
			`.launch-real-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		sandboxes.push(dir);
		await writeFile(
			join(dir, "app.ts"),
			[
				'import { createSenly } from "@senly/core";',
				"export const senly = createSenly({",
				'\tappName: "unset-env-real",',
				"\tdatabase: {},",
				"\tredis: {},",
				"\ttrustSocketAddress: true,",
				'\tsecret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,',
				"} as never);",
				"senly.$context.catch(() => {});",
				"",
			].join("\n"),
		);
		for (const name of ["NODE_ENV", "SENLY_WEBHOOK_SECRET"]) {
			vi.stubEnv(name, undefined);
		}
		vi.stubEnv("SENLY_URL", "https://billing.example.test");
		vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "consumer-secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600000");
		vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts", "--no-open"]),
			cwd: dir,
			env: {},
			pickPort: async () => 24993,
			openBrowser: async () => {},
			recordLaunch: async () => {},
		});
		try {
			expect(session.handshake).toMatchObject({
				readOnly: true,
				environment: "production",
			});
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}
	}, 60_000);
});
