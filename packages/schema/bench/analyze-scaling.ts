import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface BenchmarkTask {
	name: string;
	latency: { p50: number; p99: number; samplesCount: number };
}

interface TestCase {
	ancestorTitles: string[];
	benchmarks: Array<{ tasks: BenchmarkTask[] }>;
}

interface BenchmarkReport {
	testResults: Array<{ assertionResults: TestCase[] }>;
}

interface Point {
	tables: number;
	duration: number;
	p99: number;
	samples: number;
}

type ModelName = "linear" | "n log n" | "quadratic" | "exponential";

interface Fit {
	name: ModelName;
	normalizedRmse: number;
}

interface LinearRegressionResult {
	intercept: number;
	slope: number;
}

const reportPath = resolve(
	process.argv[2] ?? "benchmark-results/schema-core.json",
);
// SAFETY: Vitest's JSON benchmark reporter emits the BenchmarkReport structure produced by `bench:json`.
const report = JSON.parse(readFileSync(reportPath, "utf8")) as BenchmarkReport;
const byOperation = new Map<string, Point[]>();

for (const file of report.testResults) {
	for (const testCase of file.assertionResults) {
		const title = testCase.ancestorTitles.at(-1) ?? "";
		const match = /^(.+) schema \((\d+) tables\)$/.exec(title);
		if (!match) continue;
		const family = match[1]!.endsWith("-table") ? "chain" : match[1]!;
		const tables = Number(match[2]);

		for (const benchmark of testCase.benchmarks) {
			for (const task of benchmark.tasks) {
				const operation = family + " / " + task.name;
				const points = byOperation.get(operation) ?? [];
				if (points.some((point) => point.tables === tables))
					throw new Error(
						"Duplicate measurement for " +
							operation +
							" at " +
							tables +
							" tables",
					);
				points.push({
					tables,
					duration: task.latency.p50,
					p99: task.latency.p99,
					samples: task.latency.samplesCount,
				});
				byOperation.set(operation, points);
			}
		}
	}
}

const linearRegression = (
	xs: readonly number[],
	ys: readonly number[],
): LinearRegressionResult => {
	const xMean = xs.reduce((sum, value) => sum + value, 0) / xs.length;
	const yMean = ys.reduce((sum, value) => sum + value, 0) / ys.length;
	let numerator = 0;
	let denominator = 0;

	for (let index = 0; index < xs.length; index += 1) {
		const x = xs[index]!;
		const y = ys[index]!;
		numerator += (x - xMean) * (y - yMean);
		denominator += (x - xMean) ** 2;
	}

	return {
		intercept: yMean - (numerator / denominator) * xMean,
		slope: numerator / denominator,
	};
};

const normalizedRmse = (
	actual: readonly number[],
	predicted: readonly number[],
): number => {
	const mean = actual.reduce((sum, value) => sum + value, 0) / actual.length;
	const squaredError = actual.reduce(
		(sum, value, index) => sum + (value - predicted[index]!) ** 2,
		0,
	);
	return Math.sqrt(squaredError / actual.length) / mean;
};

const fitBasis = (
	name: ModelName,
	points: readonly Point[],
	basis: (tables: number) => number,
): Fit => {
	const xs = points.map((point) => basis(point.tables));
	const ys = points.map((point) => point.duration);
	const { intercept, slope } = linearRegression(xs, ys);
	const predicted = xs.map((value) => intercept + slope * value);
	return { name, normalizedRmse: normalizedRmse(ys, predicted) };
};

const fitExponential = (points: readonly Point[]): Fit => {
	const first = points[0]!;
	const last = points.at(-1)!;
	const span = last.tables - first.tables;
	const estimatedSlope = Math.log(last.duration / first.duration) / span;
	const slopeLimit = Math.max(Math.abs(estimatedSlope) * 4, 8 / span);

	const evaluate = (slope: number) => {
		const basis = points.map((point) =>
			Math.exp(slope * (point.tables - first.tables)),
		);
		const amplitude =
			points.reduce(
				(sum, point, index) => sum + point.duration * basis[index]!,
				0,
			) / basis.reduce((sum, value) => sum + value ** 2, 0);
		const predicted = basis.map((value) => amplitude * value);
		const squaredError = points.reduce(
			(sum, point, index) => sum + (point.duration - predicted[index]!) ** 2,
			0,
		);
		return { predicted, squaredError };
	};

	const goldenRatio = (Math.sqrt(5) - 1) / 2;
	let lower = -slopeLimit;
	let upper = slopeLimit;
	let leftSlope = upper - goldenRatio * (upper - lower);
	let rightSlope = lower + goldenRatio * (upper - lower);
	let left = evaluate(leftSlope);
	let right = evaluate(rightSlope);

	for (let iteration = 0; iteration < 80; iteration += 1) {
		if (left.squaredError <= right.squaredError) {
			upper = rightSlope;
			rightSlope = leftSlope;
			right = left;
			leftSlope = upper - goldenRatio * (upper - lower);
			left = evaluate(leftSlope);
		} else {
			lower = leftSlope;
			leftSlope = rightSlope;
			left = right;
			rightSlope = lower + goldenRatio * (upper - lower);
			right = evaluate(rightSlope);
		}
	}

	const best = left.squaredError <= right.squaredError ? left : right;
	return {
		name: "exponential",
		normalizedRmse: normalizedRmse(
			points.map((point) => point.duration),
			best.predicted,
		),
	};
};

const percent = (value: number): string => `${(value * 100).toFixed(2)}%`;
const decimal = (value: number): string => value.toFixed(3);

if (!byOperation.size)
	throw new Error("Benchmark report contains no measurements");
console.log("Empirical fits for " + reportPath);
console.log(
	"These fits describe the sampled sizes only. They cannot establish asymptotic complexity.",
);
console.log("");
console.log(
	"| Operation | Power k | Best model | Linear error | n log n error | Quadratic error | Exponential error |",
);
console.log("| --- | ---: | --- | ---: | ---: | ---: | ---: |");

for (const [operation, unsorted] of byOperation) {
	const points = [...unsorted].sort(
		(left, right) => left.tables - right.tables,
	);
	if (points.length < 3) continue;

	const power = linearRegression(
		points.map((point) => Math.log(point.tables)),
		points.map((point) => Math.log(point.duration)),
	).slope;
	const linear = fitBasis("linear", points, (tables) => tables);
	const nLogN = fitBasis(
		"n log n",
		points,
		(tables) => tables * Math.log2(tables),
	);
	const quadratic = fitBasis("quadratic", points, (tables) => tables ** 2);
	const exponential = fitExponential(points);
	const fits = [linear, nLogN, quadratic, exponential];
	const best = [...fits].sort(
		(left, right) => left.normalizedRmse - right.normalizedRmse,
	)[0]!;

	console.log(
		`| ${operation} | ${power.toFixed(3)} | ${best.name} | ${percent(linear.normalizedRmse)} | ${percent(nLogN.normalizedRmse)} | ${percent(quadratic.normalizedRmse)} | ${percent(exponential.normalizedRmse)} |`,
	);
}

console.log("");
console.log(
	"| Family / operation | Tables | First median | Last median | Last p99 | Last samples | Growth | Last ms/table |",
);
console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");

for (const [operation, unsorted] of byOperation) {
	const points = [...unsorted].sort(
		(left, right) => left.tables - right.tables,
	);
	const first = points[0];
	const last = points.at(-1);
	if (!first || !last) continue;

	console.log(
		`| ${operation} | ${first.tables}–${last.tables} | ${decimal(first.duration)} ms | ${decimal(last.duration)} ms | ${decimal(last.p99)} ms | ${last.samples} | ${(last.duration / first.duration).toFixed(2)}x | ${decimal(last.duration / last.tables)} |`,
	);
}
