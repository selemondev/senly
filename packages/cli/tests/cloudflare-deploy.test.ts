import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { deployStudio } from "../src/cloudflare/deploy";

const host = "studio.example.com";
const target = {
	appName: "Acme",
	hostname: host,
	mode: "production" as const,
	owner: "billing@example.com",
	key: Buffer.alloc(32, 11).toString("base64url"),
};

it("stops before creating an Access application when DNS already points at a different service", async () => {
	const writes: string[] = [];
	const fetch = async (url: string, init: RequestInit) => {
		if (init.method) writes.push(url);
		if (url.endsWith("/settings")) return new Response(null, { status: 404 });
		const result = url.includes("/zones?")
			? [{ id: "zone", name: "example.com" }]
			: url.includes("/dns_records?")
				? [{ type: "CNAME" }]
				: [];
		return Response.json({ success: true, result });
	};
	await expect(
		deployStudio(
			{ accountId: "account", apiToken: "api-token", fetch },
			target,
			".",
		),
	).rejects.toThrow("DNS record");
	expect(writes).toEqual([]);
});

it("publishes private HTML and the authenticated Worker, reuses the release and refuses downgrades", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "senly-cloudflare-"));
	const root = join(cwd, "node_modules/@senly/studio");
	const workerPath = join(cwd, "gateway.mjs");
	let uploadCount = 0;
	let attached = false;
	let app: { id: string; aud: string } | undefined;
	let bindings: { name: string; type: string; text?: string }[] | undefined;
	const html: string[] = [];
	const fetch = async (url: string, init: RequestInit) => {
		const path = new URL(url).pathname.split("/client/v4/")[1] ?? "";
		const ok = <T>(result: T) => Response.json({ success: true, result });
		if (path.endsWith("/settings"))
			return bindings ? ok({ bindings }) : new Response(null, { status: 404 });
		if (path.endsWith("/domains"))
			return ok(attached ? [{ hostname: host, service: attachedWorker }] : []);
		if (path === "zones") return ok([{ id: "zone", name: "example.com" }]);
		if (path.startsWith("zones/")) return ok([]);
		if (path.endsWith("/organizations"))
			return ok({ auth_domain: "acme.cloudflareaccess.com" });
		if (path.endsWith("/identity_providers"))
			return ok([{ type: "onetimepin", id: "otp" }]);
		if (path.endsWith("/apps") && !init.method) return ok(app ? [app] : []);
		if (path.endsWith("/apps")) {
			app = {
				...JSON.parse(String(init.body)),
				id: "studio",
				aud: "specific-aud",
			};
			return ok(app);
		}
		if (path.endsWith("/apps/studio")) return ok(app);
		if (path.endsWith("/assets-upload-session")) {
			const { manifest } = JSON.parse(String(init.body));
			expect(Object.keys(manifest)).toContain("/reference/index.html");
			return ok({
				jwt: "upload",
				buckets: [
					[manifest["/index.html"].hash],
					[manifest["/reference/index.html"].hash],
				],
			});
		}
		if (path.endsWith("/assets/upload") && init.body instanceof FormData) {
			expect(new Headers(init.headers).get("authorization")).toBe(
				"Bearer upload",
			);
			for (const hash of init.body.keys()) {
				const file = init.body.get(hash);
				if (!(file instanceof Blob)) throw new Error("File expected");
				html.push(Buffer.from(await file.text(), "base64").toString());
			}
			return ok(html.length === 2 ? { jwt: "completed" } : {});
		}
		if (path.endsWith("/subdomain"))
			return ok({ enabled: false, previews_enabled: false });
		if (path.endsWith("/domains/records")) {
			expect(app).toBeDefined();
			expect(bindings).toBeDefined();
			attached = true;
			return ok([]);
		}
		if (path.includes("/workers/scripts/") && init.body instanceof FormData) {
			const metadata = init.body.get("metadata");
			if (!(metadata instanceof Blob)) throw new Error("No metadata");
			const parsed = JSON.parse(await metadata.text());
			expect(parsed.compatibility_flags).toContain("enable_request_signal");
			expect(parsed.assets).toMatchObject({
				jwt: "completed",
				config: { run_worker_first: true },
			});
			expect(init.body.has(parsed.main_module)).toBe(true);
			bindings = parsed.bindings;
			expect(bindings).toContainEqual({
				name: "ACCESS_AUD",
				type: "plain_text",
				text: "specific-aud",
			});
			expect(bindings).toContainEqual({
				name: "RELAY_KEY",
				type: "secret_text",
				text: expect.any(String),
			});
			expect(JSON.stringify(bindings)).not.toContain(target.key);
			uploadCount++;
			return ok({});
		}
		throw new Error("Unexpected request " + path);
	};
	const auth = { accountId: "account", apiToken: "api-token", fetch };
	let attachedWorker = "";
	try {
		for (const folder of ["ui", "reference"]) {
			const dist = join(root, folder, "dist");
			await mkdir(join(dist, "assets"), { recursive: true });
			await writeFile(
				join(dist, "index.html"),
				"<head><title>" +
					folder +
					'</title></head><script src="./assets/index.js"></script>',
			);
			await writeFile(join(dist, "assets/index.js"), "export {};");
		}
		await writeFile(join(root, "package.json"), '{"name":"@senly/studio"}');
		await writeFile(workerPath, "export default {fetch:()=>new Response()};");
		const deployed = await deployStudio(auth, target, cwd, workerPath);
		attachedWorker = deployed.workerName;
		expect(deployed.url).toBe("https://studio.example.com");
		expect(html).toHaveLength(2);
		for (const page of html)
			expect(page).toContain('name="senly-studio" content="production"');
		expect((await deployStudio(auth, target, cwd, workerPath)).uploaded).toBe(
			false,
		);
		await expect(
			deployStudio(auth, { ...target, mode: "development" }, cwd, workerPath),
		).rejects.toThrow("separate development hostname");
		expect(uploadCount).toBe(1);
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

it("identifies missing Studio assets before changing Cloudflare", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "senly-cloudflare-missing-"));
	const fetch = async (url: string, init: RequestInit) => {
		expect(init.method).toBeUndefined();
		if (url.endsWith("/settings")) return new Response(null, { status: 404 });
		const result = url.includes("/zones?")
			? [{ id: "zone", name: "example.com" }]
			: [];
		return Response.json({ success: true, result });
	};
	try {
		await expect(
			deployStudio(
				{ accountId: "account", apiToken: "token", fetch },
				target,
				cwd,
				import.meta.filename,
			),
		).rejects.toMatchObject({
			reason: "tunnel_error",
			message: expect.stringContaining("Install @senly/studio"),
		});
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});
