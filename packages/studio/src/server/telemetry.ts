import {
	createTelemetry,
	type StudioLaunchProperties,
	type TelemetryClient,
	type TelemetryClientOptions,
	type TelemetryOptions,
} from "@senly/telemetry";

import { resolveSqlExecutor } from "../lanes/database/executor";
import { CONNECTOR_VERSION } from "../version";

export type StudioLaunchRecord = {
	/** Built only once telemetry is known to be on, since it inspects the app's database option. */
	properties: () => StudioLaunchProperties;
	cwd: string;
	/** The app's `createSenly({ telemetry })` option, read from the loaded instance and so unchecked. */
	telemetry?: unknown;
};

/** `sqlAccess` is whether the database lane can read through `database`, decided exactly as the lane decides it. */
export const studioLaunchProperties = (input: {
	database: unknown;
	readOnly: boolean;
	devUi: boolean;
}): StudioLaunchProperties => {
	const { readOnly, devUi } = input;
	try {
		const executor = resolveSqlExecutor(input.database);
		executor.close?.().catch(() => undefined);
		return { readOnly, devUi, database: executor.dialect, sqlAccess: true };
	} catch {
		const { database } = input;
		const mysql =
			typeof database === "object" &&
			database !== null &&
			"getConnection" in database &&
			typeof database.getConnection === "function";
		return {
			readOnly,
			devUi,
			database: mysql ? "mysql" : null,
			sqlAccess: false,
		};
	}
};

const telemetryOptions = (option: unknown): TelemetryOptions => {
	const options: TelemetryOptions = {};
	if (typeof option !== "object" || option === null) return options;
	if ("enabled" in option && typeof option.enabled === "boolean")
		options.enabled = option.enabled;
	if ("debug" in option && typeof option.debug === "boolean")
		options.debug = option.debug;
	return options;
};

/** Records and sends `studio.launch` when telemetry is on. Never rejects; launch does not await it. */
export const recordStudioLaunch = async (
	record: StudioLaunchRecord,
	create: (
		options: TelemetryClientOptions,
	) => Promise<TelemetryClient> = createTelemetry,
): Promise<void> => {
	try {
		const client = await create({
			packageName: "@senly/studio",
			senlyVersion: CONNECTOR_VERSION,
			cwd: record.cwd,
			...telemetryOptions(record.telemetry),
		});
		if (!client.enabled) return;
		client.record("studio.launch", record.properties());
		await client.flush();
	} catch {
		// Telemetry never affects Studio.
	}
};
