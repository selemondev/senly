import { launchStudio, parseStudioFlags } from "./server/launch";
import { createBrowserOpener } from "./server/opener";
import { pickFreePort } from "./server/ports";

export const main = async (args: string[]): Promise<number> => {
	try {
		const flags = parseStudioFlags(args);
		if (
			flags.host !== undefined &&
			flags.host !== "127.0.0.1" &&
			flags.host !== "localhost"
		) {
			// The connector always binds 127.0.0.1 in Phase 1; the flag is
			// accepted but ignored.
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

		console.log(`Senly Studio running at ${session.url}`);
		console.log(`Hosted UI pairing: ${session.pairingUrl}`);
		if (session.devPairingUrl !== undefined) {
			console.log(`Dev UI pairing:    ${session.devPairingUrl}`);
		}

		await new Promise<void>((resolve) => {
			process.once("SIGINT", resolve);
			process.once("SIGTERM", resolve);
		});
		await session.stop();
		return 0;
	} catch (error) {
		// Instance/flag/port failures exit non-zero with a plain message —
		// never a stack-trace-less hang.
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
};

// Bun executes the bin file directly; argv[2..] are the CLI args.
if (import.meta.main) {
	process.exit(await main(process.argv.slice(2)));
}
