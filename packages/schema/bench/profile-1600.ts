import { mkdirSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import { basename, resolve } from "node:path";

import type { SchemaIR } from "../src/engine/index.js";
import {
	buildSchema,
	generateSQL,
	generateTriggers,
} from "../src/engine/index.js";
import type { TableBuilder } from "../src/index.js";
import { createTables } from "./fixtures.js";

interface CallFrame {
	functionName: string;
	url: string;
}

interface CpuNode {
	id: number;
	callFrame: CallFrame;
}

interface CpuProfile {
	nodes: CpuNode[];
	samples?: number[];
	timeDeltas?: number[];
}

interface HeapNode {
	callFrame: CallFrame;
	selfSize: number;
	children?: HeapNode[];
}

interface HeapProfile {
	head: HeapNode;
}

interface FrameSummary {
	frame: string;
	value: number;
}

interface CpuSummary {
	workload: string;
	iterations: number;
	elapsedMs: number;
	sampledMs: number;
	topFrames: FrameSummary[];
	profileFile: string;
}

interface MemorySummary {
	workload: string;
	iterations: number;
	liveHeapDeltaBytes: number;
	retainedHeapDeltaBytes: number;
	sampledAllocationBytes: number;
	topAllocators: FrameSummary[];
	profileFile: string;
}

interface Workload {
	name: string;
	cpuIterations: number;
	memoryIterations: number;
	// STRUCTURAL: each workload returns something different — a `SchemaIR`, a
	// print result, an aggregate of both — and the profiler never reads it; it
	// only holds the value so the allocation survives to be measured.
	run(): unknown;
}

interface ProtocolSession {
	post<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

const TABLE_COUNT = 1_600;
const OUTPUT_DIRECTORY = resolve("benchmark-results");
const tables: Record<string, TableBuilder> = createTables(TABLE_COUNT);
const schema: SchemaIR = buildSchema({ tables });

const workloads: Workload[] = [
	{
		name: "buildSchema",
		cpuIterations: 8,
		memoryIterations: 3,
		run: () => buildSchema({ tables }),
	},
	{
		name: "generateSQL-postgres",
		cpuIterations: 80,
		memoryIterations: 3,
		run: () => generateSQL({ dialect: "postgres", schema }),
	},
	{
		name: "generateSQL-mysql",
		cpuIterations: 50,
		memoryIterations: 3,
		run: () => generateSQL({ dialect: "mysql", schema }),
	},
	{
		name: "generateTriggers-postgres",
		cpuIterations: 2_000,
		memoryIterations: 3,
		run: () => generateTriggers({ dialect: "postgres", schema }),
	},
	{
		name: "generateTriggers-mysql",
		cpuIterations: 1_600,
		memoryIterations: 3,
		run: () => generateTriggers({ dialect: "mysql", schema }),
	},
	{
		name: "end-to-end",
		cpuIterations: 6,
		memoryIterations: 2,
		run: () => {
			const compiled = buildSchema({ tables });
			return {
				compiled,
				postgresSQL: generateSQL({ dialect: "postgres", schema: compiled }),
				mysqlSQL: generateSQL({ dialect: "mysql", schema: compiled }),
				postgresTriggers: generateTriggers({
					dialect: "postgres",
					schema: compiled,
				}),
				mysqlTriggers: generateTriggers({ dialect: "mysql", schema: compiled }),
			};
		},
	},
];

const frameName = (frame: CallFrame): string => {
	const functionName = frame.functionName || "(anonymous)";
	return frame.url ? `${functionName} (${basename(frame.url)})` : functionName;
};

const topFrames = (
	values: ReadonlyMap<string, number>,
	count = 12,
): FrameSummary[] =>
	[...values.entries()]
		.map(([frame, value]) => ({ frame, value }))
		.sort((left, right) => right.value - left.value)
		.slice(0, count);

const forceGc = (): void => {
	if (typeof globalThis.gc !== "function") {
		throw new Error("Run the profiler with node --expose-gc");
	}
	globalThis.gc();
};

const cpuProfile = async (
	protocol: ProtocolSession,
	workload: Workload,
): Promise<CpuSummary> => {
	await protocol.post("Profiler.enable");
	await protocol.post("Profiler.start");
	const startedAt = performance.now();

	for (let iteration = 0; iteration < workload.cpuIterations; iteration += 1) {
		workload.run();
	}

	const elapsedMs = performance.now() - startedAt;
	const { profile } = await protocol.post<{ profile: CpuProfile }>(
		"Profiler.stop",
	);
	await protocol.post("Profiler.disable");

	const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
	const frameMicros = new Map<string, number>();
	let sampledMicros = 0;

	for (let index = 0; index < (profile.samples?.length ?? 0); index += 1) {
		const node = nodes.get(profile.samples![index]!);
		const delta = profile.timeDeltas?.[index] ?? 0;
		if (!node) continue;
		const frame = frameName(node.callFrame);
		frameMicros.set(frame, (frameMicros.get(frame) ?? 0) + delta);
		sampledMicros += delta;
	}

	const profileFile = resolve(
		OUTPUT_DIRECTORY,
		`cpu-${workload.name}.cpuprofile`,
	);
	writeFileSync(profileFile, JSON.stringify(profile));

	return {
		workload: workload.name,
		iterations: workload.cpuIterations,
		elapsedMs,
		sampledMs: sampledMicros / 1_000,
		topFrames: topFrames(frameMicros).map((entry) => ({
			...entry,
			value: entry.value / 1_000,
		})),
		profileFile,
	};
};

const memoryProfile = async (
	protocol: ProtocolSession,
	workload: Workload,
): Promise<MemorySummary> => {
	forceGc();
	const heapBefore = process.memoryUsage().heapUsed;
	let result: unknown = workload.run();
	forceGc();
	const heapWithResult = process.memoryUsage().heapUsed;
	if (result === undefined)
		throw new Error("profile workload returned no result");
	result = undefined;
	forceGc();
	const heapAfterRelease = process.memoryUsage().heapUsed;

	await protocol.post("HeapProfiler.enable");
	await protocol.post("HeapProfiler.startSampling", {
		samplingInterval: 32_768,
		stackDepth: 128,
		includeObjectsCollectedByMajorGC: true,
		includeObjectsCollectedByMinorGC: true,
	});

	for (
		let iteration = 0;
		iteration < workload.memoryIterations;
		iteration += 1
	) {
		workload.run();
	}

	const { profile } = await protocol.post<{ profile: HeapProfile }>(
		"HeapProfiler.stopSampling",
	);
	await protocol.post("HeapProfiler.disable");

	const frameBytes = new Map<string, number>();
	const pending = [profile.head];
	let sampledAllocationBytes = 0;

	while (pending.length > 0) {
		const node = pending.pop()!;
		const frame = frameName(node.callFrame);
		frameBytes.set(frame, (frameBytes.get(frame) ?? 0) + node.selfSize);
		sampledAllocationBytes += node.selfSize;
		pending.push(...(node.children ?? []));
	}

	const profileFile = resolve(
		OUTPUT_DIRECTORY,
		`memory-${workload.name}.heapprofile`,
	);
	writeFileSync(profileFile, JSON.stringify(profile));

	return {
		workload: workload.name,
		iterations: workload.memoryIterations,
		liveHeapDeltaBytes: heapWithResult - heapBefore,
		retainedHeapDeltaBytes: heapAfterRelease - heapBefore,
		sampledAllocationBytes,
		topAllocators: topFrames(frameBytes),
		profileFile,
	};
};

mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
const session = new Session();
session.connect();
const protocol = session as unknown as ProtocolSession;
const cpu: CpuSummary[] = [];
const memory: MemorySummary[] = [];

try {
	for (const workload of workloads) {
		workload.run();
		cpu.push(await cpuProfile(protocol, workload));
		memory.push(await memoryProfile(protocol, workload));
	}
} finally {
	session.disconnect();
}

const environment = {
	node: process.version,
	platform: process.platform,
	architecture: process.arch,
	cpu: os.cpus()[0]?.model ?? "unknown CPU",
	tableCount: TABLE_COUNT,
};
const summary = { environment, cpu, memory };
const summaryFile = resolve(OUTPUT_DIRECTORY, "profile-1600.json");
writeFileSync(summaryFile, JSON.stringify(summary, null, 2));

console.log(`Profile summary: ${summaryFile}`);
console.table(
	cpu.map((entry) => ({
		workload: entry.workload,
		iterations: entry.iterations,
		elapsedMs: entry.elapsedMs.toFixed(1),
		sampledMs: entry.sampledMs.toFixed(1),
		topFrame: entry.topFrames[0]?.frame ?? "none",
	})),
);
console.table(
	memory.map((entry) => ({
		workload: entry.workload,
		liveMiB: (entry.liveHeapDeltaBytes / 1_048_576).toFixed(2),
		retainedMiB: (entry.retainedHeapDeltaBytes / 1_048_576).toFixed(2),
		sampledMiB: (entry.sampledAllocationBytes / 1_048_576).toFixed(2),
		topAllocator: entry.topAllocators[0]?.frame ?? "none",
	})),
);
