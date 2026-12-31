import { readFileSync } from "node:fs";

import {
	publicScope,
	publishablePackages,
} from "../../../tools/release/packages";

export function agentGuides(current: string) {
	const packages = new Map(
		publishablePackages().map(({ manifest }) => [
			publicScope(manifest.name ?? ""),
			manifest.version,
		]),
	);
	const versionOf = (name: string) => {
		const version = packages.get(name);
		if (!version) throw new Error(`Unknown package ${name}`);
		return version;
	};
	const read = (file: string) =>
		readFileSync(`guides/${file}`, "utf8")
			.replaceAll("{{api}}", current)
			.replaceAll(
				/(@senlys\/[\w-]+)@\{\{version\}\}/g,
				(_, name: string) => `${name}@${versionOf(name)}`,
			);
	const missing = new Set(packages.keys());
	const summaries: string[] = [];
	const matrix = read("capabilities.md").replace(
		/^\| `(@senlys\/[\w-]+)` +\| ([^|]+)\|/gm,
		(row, name: string, role: string) => {
			const version = versionOf(name);
			if (!missing.delete(name)) throw new Error(`Repeated package ${name}`);
			summaries.push(`- \`${name}\` ${role.trim()}`);
			return row.replace(`\`${name}\``, `\`${name}\` ${version}`);
		},
	);
	if (missing.size)
		throw new Error(`Missing capabilities for ${[...missing].join(", ")}`);

	return {
		"llms.txt": read("llms.txt").replace("{{packages}}", summaries.join("\n")),
		"capabilities.md": matrix,
		"evaluate.md": read("evaluate.md"),
		"architecture.md": read("architecture.md"),
		"integrate.md": read("integrate.md"),
		"migrate.md": read("migrate.md"),
		"quickstart.md": read("quickstart.md"),
		"sandbox.md": read("sandbox.md"),
		"SKILL.md": read("SKILL.md"),
	};
}
