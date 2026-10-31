import { launchStudio, parseStudioFlags, studioUsage } from "./server/launch";
import { createBrowserOpener } from "./server/opener";
import { pickFreePort } from "./server/ports";

export const main = async (args: string[]): Promise<number> => {
	try {
		const flags = parseStudioFlags(args, process.env);
		if (flags.help === true) {
			console.log(studioUsage(process.env));
			return 0;
		}
		if (
			flags.host !== undefined &&
			flags.host !== "127.0.0.1" &&
			flags.host !== "localhost"
		) {
			console.warn(
				"warning: --host is accepted but ignored in Phase 1; the connector binds 127.0.0.1.",
			);
		}

		const session = await launchStudio({
			flags,
			cwd: process.cwd(),
			env: process.env,
			pickPort: pickFreePort,
			openBrowser: (url) => createBrowserOpener().open(url),
		});

		console.log(`Senly Studio running at ${session.localPairingUrl}`);
		console.log(`Hosted UI pairing: ${session.pairingUrl}`);
		if (session.devPairingUrl !== undefined) {
			console.log(`Dev UI pairing:    ${session.devPairingUrl}`);
		}

		await new Promise<void>((resolve) => {
			process.on("SIGINT", resolve);
			process.on("SIGTERM", resolve);
		});
		await session.stop();
		return 0;
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
};
