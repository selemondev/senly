import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const app = fileURLToPath(
	new URL("../tests/fixtures/runtime-app", import.meta.url),
);

const failures = [];

const run = (args) => {
	const result = spawnSync(process.execPath, [cli, ...args, "--cwd", app], {
		encoding: "utf8",
		env: { ...process.env, SENLY_TELEMETRY: "0" },
		timeout: 120_000,
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};

const check = (name, ok, detail) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
	if (!ok) failures.push(`${name}: ${detail}`);
};

const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
check(
	"--help exits 0 and prints usage",
	help.status === 0 && help.stdout.includes("Usage"),
	help.stderr,
);

const migrate = run(["migrate", "--dry-run"]);
check("migrate --dry-run exits 0", migrate.code === 0, migrate.stderr);
check(
	"migrate --dry-run shows the Bun runtime from senly.json",
	/Runtime\s+Bun \S+ \(senly\.json\)/.test(migrate.stderr),
	migrate.stderr,
);

const doctor = run(["doctor", "--json"]);
const document = JSON.parse(
	(doctor.stdout.trim() || doctor.stderr.trim()).split("\n").at(-1) ?? "{}",
);
const checks = document.checks ?? document.data?.checks ?? [];
const runtime = checks.find((entry) => entry.name === "runtime");
check(
	"doctor --json reports the Bun runtime",
	runtime?.status === "pass" &&
		/^Bun \S+ \(senly\.json\)$/.test(runtime.message),
	JSON.stringify(runtime),
);

if (failures.length > 0) {
	console.error(failures.join("\n"));
	process.exit(1);
}
