import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
	type Manifest,
	publishablePackages,
	REPO_ROOT,
	type WorkspacePackage,
} from "./packages.ts";

export interface ReleaseTarget {
	tag: string;
	version: string;
	distTag: string;
	packages: WorkspacePackage[];
}

const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/;

export const releaseTarget = (
	tag: string,
	rootVersion: string,
	packages: WorkspacePackage[],
): ReleaseTarget => {
	const match = TAG.exec(tag);
	if (!match || /(?:^v|[.-])0\d+(?=[.-]|$)/.test(tag)) {
		throw new Error(
			`"${tag}" is not a release tag; expected v<major>.<minor>.<patch>`,
		);
	}
	const [, version = ""] = match;
	const mismatches: string[] = [];
	if (rootVersion !== version) {
		mismatches.push(
			`package.json has version ${rootVersion}; the tag says ${version}`,
		);
	}
	for (const pkg of packages) {
		if (pkg.manifest.version !== version) {
			mismatches.push(
				`${pkg.dir}/package.json has version ${pkg.manifest.version ?? "missing"}; the tag says ${version}`,
			);
		}
	}
	if (mismatches.length > 0) {
		throw new Error(mismatches.join("\n"));
	}
	return {
		tag,
		version,
		distTag: version.includes("-") ? "next" : "latest",
		packages,
	};
};

export const requireReleaseNotes = (tag: string, changelog: string): string => {
	const lines = changelog.split(/\r?\n/);
	let fence = "";
	let start = -1;
	let end = lines.length;
	for (const [index, line] of lines.entries()) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = "";
			continue;
		}
		if (
			marker?.[1] &&
			!(marker[1].startsWith("`") && marker[2]?.includes("`"))
		) {
			fence = marker[1];
			continue;
		}
		if (line.startsWith("## ")) {
			if (start !== -1) {
				end = index;
				break;
			}
			start = index;
		} else if (start !== -1 && /^### undefined\s*$/.test(line)) {
			throw new Error(
				`CHANGELOG.md contains an undefined heading under ${tag}`,
			);
		}
	}
	if (fence) {
		throw new Error("CHANGELOG.md contains an unclosed code fence");
	}
	const entry = lines.slice(start, end);
	if (
		start === -1 ||
		entry[0]?.trimEnd() !== `## ${tag}` ||
		!entry.slice(1).some((line) => line.trim())
	) {
		throw new Error(
			`CHANGELOG.md must start with release notes under "## ${tag}"`,
		);
	}
	return entry.join("\n").trimEnd();
};

const main = (): void => {
	try {
		// SAFETY: root package.json is a valid workspace manifest object.
		const rootManifest = JSON.parse(
			readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
		) as Manifest;
		const target = releaseTarget(
			process.argv[2] ?? "",
			rootManifest.version ?? "",
			publishablePackages(REPO_ROOT),
		);
		requireReleaseNotes(
			target.tag,
			readFileSync(join(REPO_ROOT, "CHANGELOG.md"), "utf8"),
		);
		console.log(
			[
				`tag=${target.tag}`,
				`version=${target.version}`,
				`dist-tag=${target.distTag}`,
				`package-count=${target.packages.length}`,
			].join("\n"),
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
};

if (import.meta.main) main();
