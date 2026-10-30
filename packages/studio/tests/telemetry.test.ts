import type {
	StudioLaunchProperties,
	TelemetryClient,
	TelemetryClientOptions,
} from "@senly/telemetry";
import { describe, expect, it } from "vitest";

import {
	recordStudioLaunch,
	studioLaunchProperties,
} from "../src/server/telemetry";

describe("studioLaunchProperties", () => {
	it("reports SQL access for a pg pool", () => {
		expect(
			studioLaunchProperties({
				database: { connect: async () => ({}) },
				readOnly: false,
				devUi: true,
			}),
		).toEqual({
			readOnly: false,
			devUi: true,
			database: "postgres",
			sqlAccess: true,
		});
	});

	it("reports a mysql2 pool as MySQL without SQL access", () => {
		expect(
			studioLaunchProperties({
				database: { getConnection: async () => ({}) },
				readOnly: true,
				devUi: false,
			}),
		).toEqual({
			readOnly: true,
			devUi: false,
			database: "mysql",
			sqlAccess: false,
		});
	});

	it("reports an adapter factory as unknown without SQL access", () => {
		expect(
			studioLaunchProperties({
				database: () => ({}),
				readOnly: true,
				devUi: false,
			}),
		).toMatchObject({ database: null, sqlAccess: false });
	});
});

const PROPERTIES: StudioLaunchProperties = {
	readOnly: true,
	devUi: false,
	database: null,
	sqlAccess: false,
};

const fakeClient = (enabled: boolean) => {
	const recorded: { event: string; properties: unknown }[] = [];
	const created: TelemetryClientOptions[] = [];
	let flushed = false;
	const create = async (
		options: TelemetryClientOptions,
	): Promise<TelemetryClient> => {
		created.push(options);
		return {
			enabled,
			debug: false,
			record: (event, properties) => {
				recorded.push({ event, properties });
			},
			flush: async () => {
				flushed = true;
			},
		};
	};
	return { create, recorded, created, flushed: () => flushed };
};

describe("recordStudioLaunch", () => {
	it("records studio.launch and flushes it", async () => {
		const client = fakeClient(true);

		await recordStudioLaunch(
			{ properties: () => PROPERTIES, cwd: "/app" },
			client.create,
		);

		expect(client.recorded).toEqual([
			{ event: "studio.launch", properties: PROPERTIES },
		]);
		expect(client.created[0]).toMatchObject({
			packageName: "@senly/studio",
			cwd: "/app",
		});
		expect(client.flushed()).toBe(true);
	});

	it("passes the app's createSenly telemetry option to the client", async () => {
		const client = fakeClient(false);

		await recordStudioLaunch(
			{
				properties: () => PROPERTIES,
				cwd: "/app",
				telemetry: { enabled: false, debug: true },
			},
			client.create,
		);

		expect(client.created[0]).toMatchObject({ enabled: false, debug: true });
	});

	it("ignores a telemetry option that isn't booleans", async () => {
		const client = fakeClient(true);

		await recordStudioLaunch(
			{
				properties: () => PROPERTIES,
				cwd: "/app",
				telemetry: { enabled: "no", debug: 1 },
			},
			client.create,
		);

		expect(client.created[0]).not.toHaveProperty("enabled");
		expect(client.created[0]).not.toHaveProperty("debug");
	});

	it("doesn't inspect the database when telemetry is off", async () => {
		const client = fakeClient(false);
		let built = false;

		await recordStudioLaunch(
			{
				properties: () => {
					built = true;
					return PROPERTIES;
				},
				cwd: "/app",
			},
			client.create,
		);

		expect(built).toBe(false);
		expect(client.recorded).toEqual([]);
	});

	it("resolves when the client fails to start", async () => {
		await expect(
			recordStudioLaunch({ properties: () => PROPERTIES, cwd: "/app" }, () =>
				Promise.reject(new Error("no disk")),
			),
		).resolves.toBeUndefined();
	});
});
