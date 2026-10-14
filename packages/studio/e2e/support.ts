import { readFileSync } from "node:fs";

export const pairingFragment = (): string => {
	const log = readFileSync(".e2e/logs/studio.log", "utf8");
	const links = log.match(/#token=[A-Za-z0-9_-]{43}&port=\d+/g);
	const latest = links?.at(-1);
	if (latest === undefined)
		throw new Error("no pairing link in .e2e/logs/studio.log");
	return latest;
};
