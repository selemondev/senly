import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { OFFICIAL_PACKAGES } from "../../packages/cli/src/core/official-packages.ts";
import {
	archiveName,
	type Manifest,
	type PackageExport,
	publicScope,
	REPO_ROOT,
	workspacePackages,
} from "./packages.ts";
import { topologicalPublishOrder } from "./publish-order.ts";

const isString = (value: PackageExport): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const owners = new Map([
	["@senly/errors", "@senly/webhooks"],
	["@senly/telemetry", "@senly/core"],
	["@senly/machines", "@senly/core"],
	["@senly/billing-core", "@senly/ui"],
]);

const localModules = ["@senly/shared", "@senly/std-env"];

const internalPath = (name: string) => `internal/${name.split("/")[1]}`;

function rewriteImports(dir: string, publish: boolean) {
	for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
		if (file === "package.json") continue;
		if (
			!/\.(?:[cm]?[jt]sx?|svelte|vue|css|map)$/.test(file) &&
			!(publish && /\.(json|md)$/.test(file))
		)
			continue;
		const path = join(dir, file);
		const source = readFileSync(path, "utf8");
		const linked = source.replace(/@senly\/[\w-]+/g, (name) => {
			if (localModules.includes(name)) return `#${internalPath(name)}`;
			const owner = owners.get(name);
			return owner ? `${owner}/${internalPath(name)}` : name;
		});
		const next = publish ? publicScope(linked) : linked;
		if (next !== source) writeFileSync(path, next);
	}
}

function embed(
	dir: string,
	target: Manifest,
	name: string,
	source: Manifest,
	path: string,
) {
	const prefix = internalPath(name);
	cpSync(join(path, "dist"), join(dir, "dist", prefix), { recursive: true });
	for (const [subpath, entry] of Object.entries(source.exports ?? {})) {
		if (subpath === "./package.json") continue;
		const local = localModules.includes(name);
		const key = `${local ? "#" : "./"}${prefix}${subpath.slice(1)}`;
		const relocate = (value: string) => {
			if (!value.startsWith("./dist/"))
				throw new Error(`Invalid export ${name} ${subpath}`);
			return value.replace("./dist/", `./dist/${prefix}/`);
		};
		const entries = local ? (target.imports ??= {}) : (target.exports ??= {});
		if (isString(entry))
			throw new Error(`Unexpected export ${name} ${subpath}`);
		entries[key] = {
			...(entry.types && { types: relocate(entry.types) }),
			...(entry.import && { import: relocate(entry.import) }),
			default: relocate(entry.default),
		};
	}
	for (const [dep, range] of Object.entries(source.dependencies ?? {})) {
		if (dep === target.name) continue;
		target.dependencies ??= {};
		target.dependencies[dep] ??=
			range === "workspace:*" ? target.version! : range;
	}
	if (source.peerDependencies) {
		target.peerDependencies = {
			...source.peerDependencies,
			...target.peerDependencies,
		};
		target.peerDependenciesMeta = {
			...source.peerDependenciesMeta,
			...target.peerDependenciesMeta,
		};
	}
	if (Array.isArray(target.sideEffects) && Array.isArray(source.sideEffects)) {
		target.sideEffects.push(
			...source.sideEffects
				.filter((v) => v.startsWith("./dist/"))
				.map((v) => v.replace("./dist/", `./dist/${prefix}/`)),
		);
	}
}

export function packWorkspaces(
	destination: string,
	root = REPO_ROOT,
	target: "workspace" | "npm" = "workspace",
) {
	const out = resolve(destination);
	mkdirSync(out, { recursive: true });
	const packages = workspacePackages(root);
	const byName = new Map(packages.map((pkg) => [pkg.manifest.name, pkg]));
	for (const name of localModules) {
		if (!byName.get(name)?.manifest.private)
			throw new Error(`Invalid private workspace ${name}`);
	}
	for (const [name, owner] of owners) {
		if (
			!byName.get(name)?.manifest.private ||
			!OFFICIAL_PACKAGES.includes(owner)
		)
			throw new Error(`Invalid private workspace ${name} for ${owner}`);
	}
	const packed = OFFICIAL_PACKAGES.map((name) => {
		const pkg = byName.get(name);
		if (!pkg || pkg.manifest.private)
			throw new Error(`Missing public workspace ${name}`);
		for (const entry of pkg.manifest.files ?? []) {
			if (
				/(^|\/)dist$/.test(entry) &&
				!existsSync(join(root, pkg.dir, entry))
			) {
				throw new Error(
					`Build ${name} before packing. Missing ${pkg.dir}/${entry}`,
				);
			}
		}
		const stage = mkdtempSync(join(tmpdir(), "senly-package-"));
		try {
			execFileSync(
				"bun",
				["pm", "pack", "--ignore-scripts", "--quiet", "--destination", stage],
				{ cwd: join(root, pkg.dir) },
			);
			const archive = readdirSync(stage).find((file) => file.endsWith(".tgz"));
			if (!archive) throw new Error(`No tarball produced for ${name}`);
			execFileSync("tar", ["-xzf", join(stage, archive), "-C", stage]);
			const dir = join(stage, "package");
			const path = join(dir, "package.json");
			const manifest: Manifest = JSON.parse(readFileSync(path, "utf8"));
			if (manifest.name !== name || !manifest.version)
				throw new Error(`Invalid manifest for ${name}`);
			for (const [internal, owner] of owners) {
				if (owner === name) {
					const member = byName.get(internal)!;
					embed(
						dir,
						manifest,
						internal,
						member.manifest,
						join(root, member.dir),
					);
				}
			}
			for (const [internal, owner] of owners) {
				if (manifest.devDependencies) delete manifest.devDependencies[internal];
				if (!manifest.dependencies?.[internal]) continue;
				delete manifest.dependencies[internal];
				if (owner !== name) manifest.dependencies[owner] ??= manifest.version;
			}
			for (const internal of localModules) {
				if (manifest.devDependencies) delete manifest.devDependencies[internal];
				if (!manifest.dependencies?.[internal]) continue;
				const member = byName.get(internal)!;
				embed(dir, manifest, internal, member.manifest, join(root, member.dir));
				delete manifest.dependencies[internal];
			}
			for (const deps of [manifest.dependencies, manifest.peerDependencies]) {
				for (const dep of Object.keys(deps ?? {})) {
					if (byName.get(dep)?.manifest.private)
						throw new Error(`${name} depends on private workspace ${dep}`);
				}
			}
			const publish = target === "npm";
			rewriteImports(dir, publish);
			const json = JSON.stringify(manifest, null, 2) + "\n";
			const contents = publish ? publicScope(json) : json;
			writeFileSync(path, contents);
			const file = publish
				? archiveName(publicScope(name), manifest.version)
				: archive;
			const metadata =
				publish && process.platform === "linux"
					? [
							"--sort=name",
							"--mtime=@0",
							"--owner=0",
							"--group=0",
							"--numeric-owner",
						]
					: [];
			execFileSync("tar", [
				...metadata,
				"-czf",
				join(out, file),
				"-C",
				stage,
				"package",
			]);
			const packedManifest: Manifest = JSON.parse(contents);
			return { dir: pkg.dir, file, manifest: packedManifest };
		} finally {
			rmSync(stage, { recursive: true, force: true });
		}
	});
	return topologicalPublishOrder(packed);
}
