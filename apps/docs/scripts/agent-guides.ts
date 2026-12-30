import { readFileSync } from "node:fs";

import {
	publicScope,
	publishablePackages,
} from "../../../tools/release/packages";

export function agentGuides(current: string) {
	const read = (file: string) =>
		readFileSync(`guides/${file}`, "utf8").replaceAll("{{api}}", current);
	const packages = new Map(
		publishablePackages().map(({ manifest }) => [
			publicScope(manifest.name ?? ""),
			manifest.version,
		]),
	);
	const summaries: string[] = [];
	const matrix = read("capabilities.md").replace(
		/^\| `(@senlys\/[\w-]+)` +\| ([^|]+)\|/gm,
		(row, name: string, role: string) => {
			const version = packages.get(name);
			if (!version) throw new Error(`Unknown or repeated package ${name}`);
			packages.delete(name);
			summaries.push(`- \`${name}\` ${role.trim()}`);
			return row.replace(`\`${name}\``, `\`${name}\` ${version}`);
		},
	);
	if (packages.size)
		throw new Error(
			`Missing capabilities for ${[...packages.keys()].join(", ")}`,
		);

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
