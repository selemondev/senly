"use client";

import { UsageChart, UsageMeters } from "@senly/react";
import { useState } from "react";

import "./usage-demo.css";

// `format` is a bound getter, so it can be passed around as a plain function.
const formatNumber = new Intl.NumberFormat("en-KE").format;

const RESETS_ON = "Nov 1";

const METERS = [
	{
		id: "calls",
		name: "API calls",
		used: 48_210,
		limit: 100_000,
		unit: "calls",
		resetsOn: RESETS_ON,
	},
	{
		id: "sms",
		name: "SMS sent",
		used: 850,
		limit: 1_000,
		unit: "messages",
		resetsOn: RESETS_ON,
	},
	{
		id: "storage",
		name: "Storage",
		used: 50,
		limit: 50,
		unit: "GB",
		resetsOn: RESETS_ON,
	},
];

const DAILY: readonly [date: string, live: number, test: number][] = [
	["Sep 22", 1150, 460],
	["Sep 23", 1360, 470],
	["Sep 24", 1310, 450],
	["Sep 25", 1120, 400],
	["Sep 26", 810, 250],
	["Sep 27", 970, 220],
	["Sep 28", 1520, 320],
	["Sep 29", 1430, 370],
	["Sep 30", 1260, 440],
	["Oct 1", 1300, 490],
	["Oct 2", 1550, 510],
	["Oct 3", 1210, 350],
	["Oct 4", 1120, 310],
	["Oct 5", 1400, 380],
	["Oct 6", 1490, 350],
	["Oct 7", 1740, 360],
	["Oct 8", 1830, 410],
	["Oct 9", 1670, 480],
	["Oct 10", 1110, 380],
	["Oct 11", 1210, 390],
	["Oct 12", 1930, 520],
	["Oct 13", 1970, 460],
	["Oct 14", 1800, 410],
	["Oct 15", 1710, 380],
	["Oct 16", 1880, 400],
	["Oct 17", 1520, 320],
	["Oct 18", 1520, 370],
	["Oct 19", 1920, 570],
	["Oct 20", 1870, 580],
	["Oct 21", 2080, 550],
];

const RANGES = [
	{ value: "7d", label: "7 days" },
	{ value: "30d", label: "30 days" },
];

const SERIES = [
	{ key: "live", label: "Live" },
	{ key: "test", label: "Test" },
];

export function UsageDemo() {
	const [range, setRange] = useState("30d");
	const data = (range === "7d" ? DAILY.slice(-7) : DAILY).map(
		([date, live, test]) => ({ date, live, test }),
	);
	const total = data.reduce((sum, day) => sum + day.live + day.test, 0);

	return (
		<div className="@container w-full">
			<div className="mx-auto grid w-full max-w-xl gap-3 @3xl:max-w-none @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
				<UsageMeters
					className="ui-usage-demo__meters min-w-0"
					period="Oct 1 to Oct 31"
					meters={METERS}
					formatNumber={formatNumber}
					upgradeHint="Storage is full on the current plan."
					onUpgrade={() => {}}
				/>
				<UsageChart
					className="ui-usage-demo__chart min-w-0"
					title="API calls"
					description="Live and test requests per day"
					type="area"
					data={data}
					series={SERIES}
					ranges={RANGES}
					range={range}
					onRangeChange={setRange}
					// A preformatted string keeps the server and client on the same locale.
					total={formatNumber(total)}
					totalLabel="Total calls"
					formatValue={formatNumber}
				/>
			</div>
		</div>
	);
}
