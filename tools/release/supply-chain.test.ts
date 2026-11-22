import { describe, expect, it } from "vitest";

import { contentProblems, pathProblems } from "./check-pack.ts";
import {
	filesProblems,
	installScriptProblems,
	repositoryProblems,
} from "./check-package-manifests.ts";
import { senlyDependencies } from "./check-published-deps.ts";
import type { WorkspacePackage } from "./packages.ts";
import { releaseTarget } from "./release-target.ts";

const REPOSITORY = {
	type: "git",
	url: "git+https://github.com/selemondev/senly.git",
	directory: "packages/errors",
};

const errors: WorkspacePackage = {
	dir: "packages/errors",
	manifest: { name: "@senly/errors", version: "1.2.0", repository: REPOSITORY },
};

describe("pack file list", () => {
	it("passes build output, sources, readme and licence", () => {
		expect(
			pathProblems([
				"package.json",
				"README.md",
				"LICENSE",
				"dist/index.js",
				"dist/index.d.ts",
				"src/testing.ts",
				"src/contest/entry.ts",
			]),
		).toEqual([]);
	});

	it("names every file that must stay out of a tarball", () => {
		expect(
			pathProblems([
				"src/tests/helper.ts",
				"src/__fixtures__/invoice.json",
				"dist/fixtures/card.json",
				"src/money.test.ts",
				"dist/money.spec.js.map",
				"src/__snapshots__/money.ts.snap",
				".env",
				"src/.env.production",
				"certs/server.pem",
				"keys/apns.p8",
				"id_ed25519",
				".npmrc",
				"binding.gyp",
			]).map(({ file }) => file),
		).toEqual([
			"src/tests/helper.ts",
			"src/__fixtures__/invoice.json",
			"dist/fixtures/card.json",
			"src/money.test.ts",
			"dist/money.spec.js.map",
			"src/__snapshots__/money.ts.snap",
			".env",
			"src/.env.production",
			"certs/server.pem",
			"keys/apns.p8",
			"id_ed25519",
			".npmrc",
			"binding.gyp",
		]);
	});

	it("flags secrets inside shipped files", () => {
		const content = [
			"-----BEGIN RSA PRIVATE KEY-----",
			`const token = "npm_${"a".repeat(36)}";`,
			`const aws = "AKIA${"B".repeat(16)}";`,
			`const stripe = "sk_live_${"c".repeat(24)}";`,
		].join("\n");
		expect(
			contentProblems("dist/index.js", content).map(({ reason }) => reason),
		).toEqual([
			"contains a private key",
			"contains an npm token",
			"contains an AWS access key",
			"contains a Stripe live key",
		]);
	});

	it("leaves test-mode keys and key names alone", () => {
		expect(
			contentProblems(
				"dist/index.js",
				'const key = process.env.STRIPE_SECRET_KEY ?? "sk_test_123"; const kind = "PRIVATE KEY";',
			),
		).toEqual([]);
	});
});

describe("package manifests", () => {
	it("rejects every install-time lifecycle script", () => {
		expect(
			installScriptProblems({
				dir: "packages/ui",
				manifest: {
					name: "@senly/ui",
					scripts: {
						preinstall: "node a.js",
						install: "node b.js",
						postinstall: "node c.js",
						prepack: "bun run build",
					},
				},
			}),
		).toHaveLength(3);
	});

	it("allows build and pack scripts", () => {
		expect(
			installScriptProblems({
				dir: "packages/ui",
				manifest: {
					name: "@senly/ui",
					scripts: { prepack: "bun run build", build: "vite" },
				},
			}),
		).toEqual([]);
	});

	it("requires the repository url npm provenance checks", () => {
		expect(repositoryProblems(errors)).toEqual([]);
		expect(
			repositoryProblems({ ...errors, manifest: { name: "@senly/errors" } }),
		).toHaveLength(1);
		expect(
			repositoryProblems({
				...errors,
				manifest: {
					...errors.manifest,
					repository: { ...REPOSITORY, directory: "packages/ui" },
				},
			}),
		).toEqual([
			'"repository.directory" is "packages/ui"; expected "packages/errors"',
		]);
	});

	it("requires a files list on a published package", () => {
		expect(
			filesProblems({
				dir: "packages/errors",
				manifest: { name: "@senly/errors", files: ["dist"] },
			}),
		).toEqual([]);
		expect(
			filesProblems({
				dir: "packages/errors",
				manifest: { name: "@senly/errors" },
			}),
		).toEqual([
			'needs a "files" list so the tarball holds only the files named there',
		]);
	});
});

describe("release tags", () => {
	it("maps a package tag to its folder and the latest dist-tag", () => {
		expect(releaseTarget("@senly/errors@1.2.0", [errors])).toEqual({
			name: "@senly/errors",
			version: "1.2.0",
			dir: "packages/errors",
			distTag: "latest",
		});
	});

	it("publishes prereleases under next", () => {
		const beta = {
			...errors,
			manifest: { ...errors.manifest, version: "2.0.0-beta.1" },
		};
		expect(releaseTarget("@senly/errors@2.0.0-beta.1", [beta])).toMatchObject({
			distTag: "next",
		});
	});

	it("refuses tags that do not match a public package and its version", () => {
		expect(() => releaseTarget("v1.2.0", [errors])).toThrow(
			'"v1.2.0" is not a release tag; expected @senly/<package>@<version>',
		);
		expect(() => releaseTarget("@senly/errors@1.3.0", [errors])).toThrow(
			"packages/errors/package.json has version 1.2.0; the tag says 1.3.0",
		);
		expect(() => releaseTarget("@senly/studio-demo@1.2.0", [errors])).toThrow(
			"@senly/studio-demo is not a public @senly package in this repository",
		);
	});
});

describe("published @senly dependencies", () => {
	it("checks runtime and required peer @senly dependencies only", () => {
		expect(
			senlyDependencies({
				name: "@senly/core",
				dependencies: { "@senly/errors": "0.1.0", zod: "^4.0.0" },
				peerDependencies: { "@senly/react": "^0.1.0", "@senly/vue": "^0.1.0" },
				peerDependenciesMeta: { "@senly/vue": { optional: true } },
			}),
		).toEqual(["@senly/errors@0.1.0", "@senly/react@^0.1.0"]);
	});
});
