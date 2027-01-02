import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { OFFICIAL_PACKAGES } from "../../packages/cli/src/core/official-packages.ts";
import {
	failing,
	isMalware,
	lockfilePackages,
	osvAdvisories,
	type OsvRecord,
	runtimeClosure,
} from "./audit-runtime.ts";
import { contentProblems, pathProblems } from "./check-pack.ts";
import {
	filesProblems,
	installScriptProblems,
	officialListProblems,
	repositoryProblems,
	versionParityProblems,
} from "./check-package-manifests.ts";
import { senlyDependencies } from "./check-published-deps.ts";
import { publicScope, type WorkspacePackage } from "./packages.ts";
import {
	publicationState,
	publishedOnNpm,
	publishingTarget,
	verifiedEntries,
} from "./publish-all.ts";
import { topologicalPublishOrder } from "./publish-order.ts";
import { releaseTarget, requireReleaseNotes } from "./release-target.ts";
import {
	incrementSemver,
	prependChangelogSection,
	replaceManifestVersion,
} from "./release-version.ts";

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
	it("requires the first changelog entry to contain notes for the exact release", () => {
		const body =
			"## v1.2.0\n\n### Fixes\n\n- Keep invoice totals per currency.";
		expect(
			requireReleaseNotes(
				"v1.2.0",
				`# Changelog\n\n${body}\n\n## v1.1.0\n\nEarlier notes.`,
			),
		).toBe(body);
		for (const changelog of [
			"",
			`## v1.2.0-beta.1\n\nPreview.\n\n${body}`,
			"## v1.2.0\n\n```sh\n## v1.1.0\n\nEarlier notes.",
			"## v1.2.0\n\n### undefined\n\n- Fix a bug.",
			"## v1.2.0\n\n## v1.1.0\n\nEarlier notes.",
		]) {
			expect(() => requireReleaseNotes("v1.2.0", changelog)).toThrow(
				/CHANGELOG\.md/,
			);
		}
	});

	it("keeps headings inside fenced examples in the published release notes", () => {
		const entry = [
			"## v1.2.0",
			"",
			"````sh",
			"## Update dependencies",
			"```",
			"### undefined",
			"````",
			"  ~~~sh",
			"## v0.1.0",
			"  ~~~~",
			"Refresh the lockfile.",
		].join("\n");
		expect(
			requireReleaseNotes("v1.2.0", `${entry}\n\n## v1.1.0\n\nPrevious.`),
		).toBe(entry);
	});

	it("maps a lockstep release tag to version and latest dist-tag", () => {
		expect(releaseTarget("v1.2.0", "1.2.0", [errors])).toEqual({
			tag: "v1.2.0",
			version: "1.2.0",
			distTag: "latest",
			packages: [errors],
		});
	});

	it("publishes prereleases under next", () => {
		const beta = {
			...errors,
			manifest: { ...errors.manifest, version: "2.0.0-beta.1" },
		};
		expect(
			releaseTarget("v2.0.0-beta.1", "2.0.0-beta.1", [beta]),
		).toMatchObject({
			distTag: "next",
		});
	});

	it("refuses malformed tags and out-of-sync package versions", () => {
		for (const tag of ["v1.2.0-beta..2", "v1.2.0-beta.01", "v01.2.0"]) {
			expect(() => releaseTarget(tag, tag.slice(1), [])).toThrow(/release tag/);
		}
		expect(() =>
			releaseTarget("@senly/errors@1.2.0", "1.2.0", [errors]),
		).toThrow(
			'"@senly/errors@1.2.0" is not a release tag; expected v<major>.<minor>.<patch>',
		);
		expect(() => releaseTarget("v1.3.0", "1.3.0", [errors])).toThrow(
			"packages/errors/package.json has version 1.2.0; the tag says 1.3.0",
		);
		expect(() => releaseTarget("v1.2.0", "1.0.0", [errors])).toThrow(
			"package.json has version 1.0.0; the tag says 1.2.0",
		);
	});
});

describe("trusted npm releases", () => {
	const env = {
		GITHUB_ACTIONS: "true",
		GITHUB_REPOSITORY: "selemondev/senly",
		GITHUB_EVENT_NAME: "push",
		GITHUB_REF: "refs/tags/v1.2.0-beta.2",
		GITHUB_WORKFLOW_REF:
			"selemondev/senly/.github/workflows/release.yml@refs/tags/v1.2.0-beta.2",
		REPOSITORY_VISIBILITY: "public",
		ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.org/oidc",
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
	};

	it("accepts the tagged public release workflow and rejects other publishing contexts", () => {
		expect(publishingTarget(env, "1.2.0-beta.2").distTag).toBe("next");
		for (const override of [
			{ REPOSITORY_VISIBILITY: "private" },
			{ REPOSITORY_VISIBILITY: undefined },
			{ GITHUB_REPOSITORY: "other/senly" },
			{ GITHUB_EVENT_NAME: "workflow_dispatch" },
			{ GITHUB_REF: "refs/heads/dev" },
			{
				GITHUB_WORKFLOW_REF:
					"selemondev/senly/.github/workflows/ci.yml@refs/tags/v1.2.0-beta.2",
			},
			{ ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined },
			{ ACTIONS_ID_TOKEN_REQUEST_URL: undefined },
			{ NODE_AUTH_TOKEN: "test" },
			{ NPM_TOKEN: "test" },
		]) {
			expect(() =>
				publishingTarget({ ...env, ...override }, "1.2.0-beta.2"),
			).toThrow(/OIDC/);
		}
		expect(() => publishingTarget(env, "1.2.0")).toThrow(/OIDC/);
	});

	it("uses the npm scope in generated commands, imports and CLI patterns", () => {
		expect(
			publicScope(String.raw`@senly/core @senlys/ui @senly\/schema @senly/`),
		).toBe(String.raw`@senlys/core @senlys/ui @senlys\/schema @senlys/`);
		expect(
			senlyDependencies({ dependencies: { "@senlys/core": "1.2.0" } }),
		).toEqual(["@senlys/core@1.2.0"]);
	});

	it("rejects incomplete, duplicate, redirected and changed artifacts before publishing", () => {
		const dir = mkdtempSync(join(tmpdir(), "senly-manifest-"));
		const path = join(dir, "publish-order.json");
		const version = "1.2.0";
		try {
			const entries = OFFICIAL_PACKAGES.map((pkg) => {
				const slug = pkg.split("/")[1];
				const file = `senlys-${slug}-1.2.0.tgz`;
				writeFileSync(join(dir, file), "");
				return {
					name: `@senlys/${slug}`,
					version,
					file,
					integrity:
						"sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==",
				};
			});
			const check = (items: typeof entries) => {
				writeFileSync(path, JSON.stringify(items));
				return verifiedEntries(path, version);
			};
			expect(check(entries).map((item) => item.name)).toContain("@senlys/core");
			expect(() => check(entries.slice(1))).toThrow(/every public package/);
			expect(() => check([entries[1]!, ...entries.slice(1)])).toThrow(
				/Unexpected package/,
			);
			expect(() =>
				check([{ ...entries[0]!, file: "../bad.tgz" }, ...entries.slice(1)]),
			).toThrow(/Unexpected package/);
			writeFileSync(join(dir, entries.at(-1)!.file), "modified");
			expect(() => check(entries)).toThrow(/integrity mismatch/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps the package name in one path segment for both registry lookups", async () => {
		const entry = {
			name: "@senlys/provider/extra?query#fragment",
			version: "0.3.0",
			file: "senlys-provider-0.3.0.tgz",
			integrity: "sha512-expected",
		};
		const urls: string[] = [];
		await publishedOnNpm(entry, "latest", async (url) => {
			urls.push(url);
			return urls.length === 1
				? new Response(null, { status: 404 })
				: Response.json({ latest: "0.0.0-stage" });
		});
		const name = "%40senlys%2Fprovider%2Fextra%3Fquery%23fragment";
		expect(urls).toEqual([
			`https://registry.npmjs.org/${name}`,
			`https://registry.npmjs.org/-/package/${name}/dist-tags`,
		]);
	});

	it("allows the first publish only when npm confirms the staged placeholder", async () => {
		const entry = {
			name: "@senlys/provider",
			version: "0.3.0",
			file: "senlys-provider-0.3.0.tgz",
			integrity: "sha512-expected",
		};
		const lookup = (tags: Response) =>
			publishedOnNpm(entry, "latest", async (url) => {
				if (
					url ===
					"https://registry.npmjs.org/-/package/%40senlys%2Fprovider/dist-tags"
				)
					return tags;
				return Response.json({ error: "Not found" }, { status: 404 });
			});
		await expect(
			lookup(Response.json({ latest: "0.0.0-stage" })),
		).resolves.toBe(false);
		await expect(lookup(new Response(null, { status: 404 }))).rejects.toThrow(
			/404/,
		);
		await expect(lookup(Response.json({ latest: "0.4.0" }))).rejects.toThrow(
			/404/,
		);
		await expect(
			lookup(Response.json({ latest: "0.0.0-stage", next: "0.4.0-beta.1" })),
		).rejects.toThrow(/404/);
	});

	it("only accepts an existing version with matching integrity and provenance", () => {
		const entry = {
			name: "@senlys/core",
			version: "1.2.0",
			file: "senlys-core-1.2.0.tgz",
			integrity: "sha512-expected",
		};
		const dist = {
			integrity: entry.integrity,
			attestations: {
				provenance: { predicateType: "https://slsa.dev/provenance/v1" },
			},
		};
		const verified = {
			"dist-tags": { latest: "1.2.0" },
			versions: { "1.2.0": { ...entry, dist } },
		};
		expect(publicationState(entry, "latest", verified)).toBe("verified");
		expect(
			publicationState(entry, "latest", {
				"dist-tags": { latest: "1.1.0" },
				versions: {},
			}),
		).toBe("missing");
		expect(() =>
			publicationState(entry, "latest", {
				...verified,
				"dist-tags": { latest: "1.1.0" },
			}),
		).toThrow(/does not match/);
		expect(() =>
			publicationState(entry, "latest", {
				...verified,
				versions: {
					"1.2.0": {
						...entry,
						dist: { ...dist, integrity: "sha512-different" },
					},
				},
			}),
		).toThrow(/Different contents/);
		expect(() =>
			publicationState(entry, "latest", {
				...verified,
				versions: {
					"1.2.0": { ...entry, dist: { integrity: entry.integrity } },
				},
			}),
		).toThrow(/Missing npm provenance/);
	});

	it("refuses to roll next back when resuming an older partial release", () => {
		const entry = {
			name: "@senlys/cli",
			version: "1.2.0-beta.2",
			file: "senlys-cli-1.2.0-beta.2.tgz",
			integrity: "sha512-expected",
		};
		expect(() =>
			publicationState(entry, "next", {
				"dist-tags": { next: "1.2.0-beta.10" },
				versions: {},
			}),
		).toThrow(/Refusing to move/);
	});
});

describe("lockstep versioning and publish order", () => {
	it("flags any public package whose version differs from root package.json", () => {
		const drifted: WorkspacePackage = {
			dir: "packages/studio",
			manifest: { name: "@senly/studio", version: "1.1.0" },
		};
		expect(versionParityProblems("1.2.0", [errors, drifted])).toEqual([
			'@senly/studio (packages/studio) has version "1.1.0"; expected "1.2.0" to match root package.json',
		]);
	});

	it("sorts internal dependencies before dependents and rejects cycles", () => {
		const leaf: WorkspacePackage = {
			dir: "packages/errors",
			manifest: { name: "@senly/errors", version: "1.0.0" },
		};
		const mid: WorkspacePackage = {
			dir: "packages/senly",
			manifest: {
				name: "@senly/core",
				version: "1.0.0",
				dependencies: { "@senly/errors": "workspace:*" },
			},
		};
		const top: WorkspacePackage = {
			dir: "packages/cli",
			manifest: {
				name: "@senly/cli",
				version: "1.0.0",
				dependencies: { "@senly/core": "workspace:*" },
			},
		};
		expect(
			topologicalPublishOrder([top, mid, leaf]).map(
				({ manifest }) => manifest.name,
			),
		).toEqual(["@senly/errors", "@senly/core", "@senly/cli"]);

		const cycleA: WorkspacePackage = {
			dir: "packages/a",
			manifest: {
				name: "@senly/a",
				dependencies: { "@senly/b": "workspace:*" },
			},
		};
		const cycleB: WorkspacePackage = {
			dir: "packages/b",
			manifest: {
				name: "@senly/b",
				dependencies: { "@senly/a": "workspace:*" },
			},
		};
		expect(() => topologicalPublishOrder([cycleA, cycleB])).toThrow(
			"Circular dependency between publishable packages: @senly/a, @senly/b",
		);
	});

	it("increments semver versions, rewrites manifest version, and prepends changelog sections", () => {
		expect(incrementSemver("0.0.0", "minor")).toBe("0.1.0");
		expect(incrementSemver("0.1.0", "patch")).toBe("0.1.1");
		expect(incrementSemver("0.1.1", "major")).toBe("1.0.0");
		expect(incrementSemver("0.1.0", "prerelease", "beta")).toBe("0.1.1-beta.0");
		expect(incrementSemver("0.1.1-beta.0", "prerelease", "beta")).toBe(
			"0.1.1-beta.1",
		);
		expect(incrementSemver("0.1.1-beta.1", "patch")).toBe("0.1.1");
		expect(
			replaceManifestVersion(
				'{\n  "name": "@senly/ui",\n  "version": "0.0.0"\n}\n',
				"0.1.0",
			),
		).toBe('{\n  "name": "@senly/ui",\n  "version": "0.1.0"\n}\n');
		expect(
			prependChangelogSection(
				"# Changelog\n\n## v0.1.0\n\n- Old\n",
				"## v0.1.1\n\n- New",
			),
		).toBe("# Changelog\n\n## v0.1.1\n\n- New\n\n## v0.1.0\n\n- Old\n");
	});
});

describe("published Senly dependencies", () => {
	it("checks runtime and required peer Senly dependencies only", () => {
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

describe("shipped dependency closure", () => {
	const lock = {
		workspaces: {
			"packages/senly": {
				name: "@senly/core",
				dependencies: { "@senly/errors": "workspace:*", zod: "^4.0.0" },
				peerDependencies: { pg: "^8.0.0", react: "^19.0.0" },
			},
			"packages/errors": {
				name: "@senly/errors",
				dependencies: { "better-call": "1.4.5" },
			},
			"packages/docs": {
				name: "@senly/docs",
				dependencies: { miniflare: "^4.0.0" },
			},
		},
		packages: {
			"@senly/core": ["@senly/core@workspace:packages/senly"],
			"@senly/errors": ["@senly/errors@workspace:packages/errors"],
			zod: ["zod@4.6.7", "", {}, "sha512-a"],
			"better-call": [
				"better-call@1.4.5",
				"",
				{ dependencies: { zod: "^3.0.0", "@scope/util": "1.0.0" } },
				"sha512-b",
			],
			"better-call/zod": ["zod@3.25.0", "", {}, "sha512-c"],
			"@scope/util": ["@scope/util@1.0.0", "", {}, "sha512-d"],
			react: ["react@19.3.1", "", {}, "sha512-e"],
			pg: ["pg@8.23.1", "", {}, "sha512-f"],
			miniflare: ["miniflare@4.0.0", "", {}, "sha512-g"],
		},
	} satisfies Parameters<typeof runtimeClosure>[0];

	it("follows workspace and nested dependencies and every peer, optional peers included", () => {
		expect(runtimeClosure(lock, ["@senly/core"])).toEqual([
			{ name: "@scope/util", version: "1.0.0" },
			{ name: "better-call", version: "1.4.5" },
			{ name: "pg", version: "8.23.1" },
			{ name: "react", version: "19.3.1" },
			{ name: "zod", version: "3.25.0" },
			{ name: "zod", version: "4.6.7" },
		]);
	});

	it("lists every registry package in the lockfile once, skipping workspaces", () => {
		expect(
			lockfilePackages(lock).map(({ name, version }) => `${name}@${version}`),
		).toEqual([
			"zod@4.6.7",
			"better-call@1.4.5",
			"zod@3.25.0",
			"@scope/util@1.0.0",
			"react@19.3.1",
			"pg@8.23.1",
			"miniflare@4.0.0",
		]);
	});

	it("treats only MAL- ids as malware", () => {
		expect(["MAL-2025-1", "GHSA-xxxx", "CVE-2024-1"].map(isMalware)).toEqual([
			true,
			false,
			false,
		]);
	});

	it("fails high, critical and unrated advisories", () => {
		const advisory = {
			source: "OSV" as const,
			id: "X",
			title: "t",
			pkg: "p@1",
		};
		expect(
			["LOW", "moderate", "MEDIUM", "high", "CRITICAL", "unknown"].map(
				(severity) => failing({ ...advisory, severity }),
			),
		).toEqual([false, false, false, true, true, true]);
	});
});

describe("OSV version ranges", () => {
	const id = "GHSA-96x6-fvhx-49hg";
	const pkg = { name: "nuxt", ecosystem: "npm" };
	const previous = {
		package: pkg,
		ranges: [{ type: "SEMVER", events: [{ introduced: "3.0.0" }] }],
		database_specific: { last_known_affected_version_range: "< 4.0.0" },
	};
	const current = {
		package: pkg,
		ranges: [
			{ type: "SEMVER", events: [{ introduced: "4.0.0" }, { fixed: "4.6.4" }] },
		],
	};
	const record = {
		id,
		database_specific: { github_reviewed: true, severity: "MODERATE" },
		affected: [current, previous],
	};

	const audit = async (versions: string[], detail: OsvRecord, match = id) => {
		vi.stubGlobal("fetch", async (url: string) =>
			url.endsWith("/querybatch")
				? Response.json({
						results: versions.map(() => ({ vulns: [{ id: match }] })),
					})
				: Response.json(detail),
		);
		try {
			return await osvAdvisories(
				versions.map((version) => ({ name: "nuxt", version })),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	};

	it("keeps affected versions on both branches and clears the fixed release and later patches", async () => {
		const results = await audit(["3.21.6", "4.6.3", "4.6.4", "4.7.1"], record);
		expect(results.map((result) => result.pkg)).toEqual([
			"nuxt@3.21.6",
			"nuxt@4.6.3",
		]);
	});

	it("keeps matches when the version ranges do not prove a fix for this package", async () => {
		for (const affected of [
			[
				previous,
				{ ...current, package: { ...pkg, name: "@nuxt/nitro-server" } },
			],
			[current, { ...previous, database_specific: {} }],
			[current, previous, { ...current, versions: ["4.7.1"] }],
			[
				current,
				previous,
				{
					...current,
					ranges: [{ type: "SEMVER", events: [{ introduced: "4.7.0" }] }],
				},
			],
		]) {
			expect(await audit(["4.7.1"], { ...record, affected })).toHaveLength(1);
		}
	});

	it("keeps prerelease and malware matches even with a fixed stable release", async () => {
		expect(await audit(["4.7.1-beta.1"], record)).toHaveLength(1);
		const malware = "MAL-2026-1";
		expect(
			await audit(["4.7.1"], { ...record, id: malware }, malware),
		).toMatchObject([{ severity: "malware" }]);
	});

	it("keeps blocking matches even when the version data suggests a fix", async () => {
		for (const severity of [undefined, "HIGH", "CRITICAL"]) {
			const results = await audit(["4.7.1"], {
				...record,
				database_specific: { github_reviewed: true, severity },
			});
			expect(results.filter(failing)).toHaveLength(1);
		}
	});

	it("follows the remaining pages for the right package", async () => {
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (!url.endsWith("/querybatch")) return Response.json(record);
			const { queries } = await new Response(init.body).json();
			if (queries.length === 2)
				return Response.json({ results: [{}, { next_page_token: "next" }] });
			if (queries[0]?.page_token !== "next" || queries[0]?.version !== "4.6.3")
				return new Response(null, { status: 400 });
			return Response.json({ results: [{ vulns: [{ id }] }] });
		});
		try {
			const result = await osvAdvisories([
				{ name: "nuxt", version: "4.7.1" },
				{ name: "nuxt", version: "4.6.3" },
			]);
			expect(result.map((item) => item.pkg)).toEqual(["nuxt@4.6.3"]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("stops the audit if OSV sends a different advisory", async () => {
		await expect(
			audit(["4.7.1"], { ...record, id: "GHSA-other" }),
		).rejects.toThrow(/wrong record/);
	});
});

describe("official package list", () => {
	it("names public packages missing from the list and list entries with no package", () => {
		expect(
			officialListProblems(
				["@senly/core", "@senly/new"],
				["@senly/core", "@senly/old"],
			),
		).toEqual([
			"@senly/new is public but missing from packages/cli/src/core/official-packages.ts",
			"@senly/old is in packages/cli/src/core/official-packages.ts but no public package has that name",
		]);
	});
});
