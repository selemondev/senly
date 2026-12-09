import {
	createTelemetry,
	type StudioLaunchProperties,
	type TelemetryClient,
	type TelemetryClientOptions,
	type TelemetryOptions,
} from "@senly/telemetry";
import * as z from "zod";

import { resolveSqlExecutor } from "../lanes/database/executor";
import { CONNECTOR_VERSION } from "../version";

export type StudioLaunchRecord = {
	properties: () => StudioLaunchProperties;
	cwd: string;
	telemetry?: unknown;
};

const rawTelemetryOptionsSchema = z.object({
	enabled: z.boolean().optional().catch(undefined),
	debug: z.boolean().optional().catch(undefined),
});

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
			database instanceof Object &&
			"getConnection" in database &&
			database.getConnection instanceof Function;
		return {
			readOnly,
			devUi,
			database: mysql ? "mysql" : null,
			sqlAccess: false,
		};
	}
};

const telemetryOptions = (option: unknown): TelemetryOptions => {
	const parsed = rawTelemetryOptionsSchema.safeParse(option);
	if (!parsed.success) return {};
	const options: TelemetryOptions = {};
	if (parsed.data.enabled !== undefined) options.enabled = parsed.data.enabled;
	if (parsed.data.debug !== undefined) options.debug = parsed.data.debug;
	return options;
};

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
			notice: (notice) => console.warn(notice),
		});
		if (!client.enabled) return;
		client.record("studio.launch", record.properties());
		await client.flush();
	} catch {}
};
