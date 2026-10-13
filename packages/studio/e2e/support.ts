import { readFileSync } from "node:fs";

// The connector rotates its token every run and prints it only to stdout; the log appends across runs, so take the newest link.
export const pairingFragment = (): string => {
	const log = readFileSync(".e2e/logs/studio.log", "utf8");
	const links = log.match(/#token=[A-Za-z0-9_-]{43}&port=\d+/g);
	const latest = links?.at(-1);
	if (latest === undefined)
		throw new Error("no pairing link in .e2e/logs/studio.log");
	return latest;
};
