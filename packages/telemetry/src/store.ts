import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import { type NodeBuiltins, nodeBuiltins } from "./builtins.js";

export type TelemetrySettings = {
	enabled?: boolean;
	anonymousId?: string;
	projectSecret?: string;
	noticeShownAt?: string;
};

const settingsSchema = z.object({
	enabled: z.boolean().optional().catch(undefined),
	anonymousId: z.uuidv4().optional().catch(undefined),
	projectSecret: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional()
		.catch(undefined),
	noticeShownAt: z.iso.datetime().optional().catch(undefined),
});

function settingsPath({ os, path }: NodeBuiltins): string | null {
	try {
		if (os.platform() === "win32") {
			const appData =
				getEnvVar("APPDATA") || path.join(os.homedir(), "AppData", "Roaming");
			return path.join(appData, "senly", "telemetry.json");
		}
		const xdg = getEnvVar("XDG_CONFIG_HOME");
		const configHome =
			xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config");
		return path.join(configHome, "senly", "telemetry.json");
	} catch {
		return null;
	}
}

export async function getTelemetrySettingsPath(): Promise<string | null> {
	const builtins = await nodeBuiltins();
	return builtins ? settingsPath(builtins) : null;
}

function readSettings(builtins: NodeBuiltins, file: string): TelemetrySettings {
	try {
		const parsed = settingsSchema.safeParse(
			JSON.parse(builtins.fs.readFileSync(file, "utf8")),
		);
		return parsed.success ? parsed.data : {};
	} catch {
		return {};
	}
}

export async function readTelemetrySettings(): Promise<TelemetrySettings> {
	const builtins = await nodeBuiltins();
	const file = builtins && settingsPath(builtins);
	return builtins && file ? readSettings(builtins, file) : {};
}

export async function updateTelemetrySettings(
	patch: TelemetrySettings,
): Promise<boolean> {
	const builtins = await nodeBuiltins();
	const file = builtins && settingsPath(builtins);
	if (!builtins || !file) return false;
	const next = { ...readSettings(builtins, file), ...patch };
	try {
		builtins.fs.mkdirSync(builtins.path.dirname(file), { recursive: true });
		builtins.fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
		return true;
	} catch {
		return false;
	}
}
