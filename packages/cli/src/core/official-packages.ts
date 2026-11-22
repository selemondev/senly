export const OFFICIAL_PACKAGES = [
	"@senly/billing-core",
	"@senly/cli",
	"@senly/core",
	"@senly/email",
	"@senly/errors",
	"@senly/logger",
	"@senly/machines",
	"@senly/react",
	"@senly/redis",
	"@senly/schema",
	"@senly/shared",
	"@senly/std-env",
	"@senly/studio",
	"@senly/svelte",
	"@senly/telemetry",
	"@senly/ui",
	"@senly/vue",
	"@senly/webhooks",
];

const distance = (a: string, b: string): number => {
	const rows = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) =>
			i === 0 ? j : j === 0 ? i : 0,
		),
	);
	for (let i = 1; i <= a.length; i += 1) {
		for (let j = 1; j <= b.length; j += 1) {
			const row = rows[i] ?? [];
			const above = rows[i - 1] ?? [];
			row[j] = Math.min(
				(above[j] ?? 0) + 1,
				(row[j - 1] ?? 0) + 1,
				(above[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				row[j] = Math.min(row[j] ?? 0, (rows[i - 2]?.[j - 2] ?? 0) + 1);
			}
		}
	}
	return rows[a.length]?.[b.length] ?? 0;
};

export const looksLikeSenly = (name: string): boolean => {
	if (name.startsWith("@senly/")) return true;
	const head = name.startsWith("@")
		? (name.slice(1).split("/")[0] ?? "")
		: (name.split(/[-_./]/)[0] ?? "");
	return head.startsWith("senly") || distance(head, "senly") <= 1;
};

export const unofficialPackages = (names: Iterable<string>): string[] =>
	[...new Set(names)]
		.filter((name) => looksLikeSenly(name) && !OFFICIAL_PACKAGES.includes(name))
		.sort();
