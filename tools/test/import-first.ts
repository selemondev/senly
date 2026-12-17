const [specifier] = process.argv.slice(2);
if (specifier === undefined) throw new Error("Pass the module to import.");

const MARKER = "senly-import-first:";

const failures: unknown[] = [];
process.on("uncaughtException", (error) => failures.push(error));
process.on("unhandledRejection", (error) => failures.push(error));

try {
	await import(specifier);
	await Bun.sleep(0);
} catch (error) {
	failures.push(error);
}

const [failure] = failures.filter(
	(error) =>
		!(error instanceof Error && error.name === "OptionalPackageMissingError"),
);
const report =
	failure === undefined
		? "loaded"
		: failure instanceof Error
			? `failed\n${(failure.stack || `${failure.name}: ${failure.message}`).split("\n").slice(0, 6).join("\n")}`
			: `failed\n${String(failure)}`;
process.stdout.write(`\n${MARKER}${report}\n`);
process.exit(0);

export {};
