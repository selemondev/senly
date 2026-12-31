import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { $ } from "bun";

import { OFFICIAL_PACKAGES } from "../../packages/cli/src/core/official-packages.ts";
import { archiveIntegrity, type PublishEntry } from "./pack-all.ts";
import { archiveName, publicScope } from "./packages.ts";
import { releaseTarget } from "./release-target.ts";

const registry = "https://registry.npmjs.org";

export const publishingTarget = (env: NodeJS.ProcessEnv, version: string) => {
	if (
		env.GITHUB_ACTIONS !== "true" ||
		env.GITHUB_EVENT_NAME !== "push" ||
		env.GITHUB_REPOSITORY !== "selemondev/senly" ||
		env.REPOSITORY_VISIBILITY !== "public" ||
		env.GITHUB_REF !== `refs/tags/v${version}` ||
		env.GITHUB_WORKFLOW_REF !==
			`selemondev/senly/.github/workflows/release.yml@${env.GITHUB_REF}` ||
		!env.ACTIONS_ID_TOKEN_REQUEST_URL ||
		!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ||
		env.NPM_TOKEN ||
		env.NODE_AUTH_TOKEN
	) {
		throw new Error(
			"Publishing requires a public Senly release tag and GitHub Actions OIDC without an npm token",
		);
	}
	return releaseTarget(`v${version}`, version, []);
};

export const verifiedEntries = (
	path: string,
	version: string,
): PublishEntry[] => {
	const entries: PublishEntry[] = JSON.parse(readFileSync(path, "utf8"));
	const expected = new Set(OFFICIAL_PACKAGES.map(publicScope));
	if (!Array.isArray(entries) || entries.length !== expected.size)
		throw new Error("Expected one tarball for every public package");
	for (const entry of entries) {
		if (
			!expected.delete(entry.name) ||
			entry.version !== version ||
			entry.file !== archiveName(entry.name, version)
		)
			throw new Error(`Unexpected package in release manifest: ${entry.name}`);
		if (entry.integrity !== archiveIntegrity(join(dirname(path), entry.file)))
			throw new Error(`Tarball integrity mismatch for ${entry.name}`);
	}
	return entries;
};

interface RegistryVersion {
	name: string;
	version: string;
	dist?: {
		integrity?: string;
		attestations?: { provenance?: { predicateType?: string } };
	};
}

const checkPublished = (entry: PublishEntry, published: RegistryVersion) => {
	if (
		published.name !== entry.name ||
		published.version !== entry.version ||
		published.dist?.integrity !== entry.integrity
	)
		throw new Error(
			`Different contents already published for ${entry.name}@${entry.version}`,
		);
	if (!published.dist?.attestations?.provenance?.predicateType)
		throw new Error(
			`Missing npm provenance for ${entry.name}@${entry.version}`,
		);
};

interface RegistryPackage {
	"dist-tags": Record<string, string>;
	versions: Record<string, RegistryVersion>;
}

export const publicationState = (
	entry: PublishEntry,
	distTag: string,
	pkg: RegistryPackage,
) => {
	const current = pkg["dist-tags"][distTag];
	if (current && Bun.semver.order(current, entry.version) > 0)
		throw new Error(
			`Refusing to move ${entry.name}@${distTag} back from ${current} to ${entry.version}`,
		);
	const published = pkg.versions[entry.version];
	if (!published) return "missing";
	checkPublished(entry, published);
	if (current !== entry.version)
		throw new Error(
			`${entry.name}@${distTag} does not match the published version ${entry.version}`,
		);
	return "verified";
};

export const publishedOnNpm = async (
	entry: PublishEntry,
	distTag: string,
	request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) => {
	const name = entry.name.replace("/", "%2f");
	const get = (path: string) =>
		request(`${registry}/${path}`, {
			signal: AbortSignal.timeout(15_000),
			redirect: "error",
			headers: { "cache-control": "no-cache" },
		});
	const response = await get(name);
	if (response.status === 404) {
		const tags = await get(`-/package/${name}/dist-tags`);
		if (
			tags.ok &&
			isDeepStrictEqual(await tags.json(), { latest: "0.0.0-stage" })
		)
			return false;
	}
	if (!response.ok)
		throw new Error(`npm returned ${response.status} for ${entry.name}`);
	return publicationState(entry, distTag, await response.json()) === "verified";
};

const unpublished = async (entries: PublishEntry[], distTag: string) => {
	const verified = await Promise.all(
		entries.map((entry) => publishedOnNpm(entry, distTag)),
	);
	return entries.filter((_, i) => !verified[i]);
};

const main = async () => {
	const [manifestPath, version] = process.argv.slice(2);
	if (!manifestPath || !version)
		throw new Error("Pass publish-order.json and a version");
	const { distTag } = publishingTarget(process.env, version);
	const entries = verifiedEntries(manifestPath, version);
	let pending = await unpublished(entries, distTag);
	for (const entry of pending) {
		const path = join(dirname(manifestPath), entry.file);
		await $`npm publish ${path} --registry=${registry} --ignore-scripts --provenance --access public --tag ${distTag}`;
	}
	const deadline = Date.now() + 15 * 60_000;
	while (pending.length) {
		pending = await unpublished(pending, distTag);
		if (!pending.length) break;
		const names = pending.map((entry) => entry.name).join(", ");
		if (Date.now() >= deadline)
			throw new Error(`Unverified npm packages: ${names}`);
		console.log(`Waiting for npm: ${names}`);
		await Bun.sleep(15_000);
	}
	console.log(
		`Verified ${entries.length} packages at ${version} (${distTag}) with provenance.`,
	);
};

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
