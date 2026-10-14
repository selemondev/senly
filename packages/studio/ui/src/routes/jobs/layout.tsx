import { Button } from "@senly/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useCallback, useState } from "react";
import type { ReactElement } from "react";

import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { useConnection } from "../../shell/connection";

import "../domain.css";
import "./jobs.css";
import { EnqueueJobSheet } from "./enqueue";
import { EnqueueSheetProvider } from "./enqueue-context";
import type { JobDraft } from "./enqueue-context";
import { initialJobRunsSearch } from "./search";

const TABS = ["overview", "runs", "errors", "metrics", "schedulers"] as const;
type JobsTab = (typeof TABS)[number];

const TAB_LABELS: Record<JobsTab, string> = {
	overview: "Overview",
	runs: "Runs",
	errors: "Errors",
	metrics: "Metrics",
	schedulers: "Schedulers",
};

/** The tab a path belongs to; a job's own page sits outside the tab row. */
const jobsTabOf = (pathname: string): JobsTab | undefined => {
	const [section, ...rest] = pathname
		.replace(/^\/jobs\/?/, "")
		.split("/")
		.filter((part) => part !== "");
	if (rest.length > 0) return undefined;
	if (section === undefined) return "overview";
	return TABS.find((tab) => tab !== "overview" && tab === section);
};

export const JobsLayout = (): ReactElement => {
	const { handshake } = useConnection();
	const navigate = useNavigate();
	const tab = useLocation({
		select: (location) => jobsTabOf(location.pathname),
	});
	const [sheet, setSheet] = useState<{
		open: boolean;
		draft: JobDraft | undefined;
	}>({ open: false, draft: undefined });

	// Stable, so pages that list `open` in an effect or memo do not re-run on every layout render.
	const openSheet = useCallback((draft?: JobDraft) => {
		setSheet({ open: true, draft });
	}, []);

	return (
		<EnqueueSheetProvider open={openSheet}>
			<div className="domain-list jobs-layout">
				{tab === undefined ? null : (
					<div className="jobs-layout__bar">
						<h1 className="studio-visually-hidden">Jobs</h1>

						<Tabs
							className="jobs-layout__tabs"
							value={tab}
							onValueChange={(next: JobsTab) => {
								if (next === tab) return;
								switch (next) {
									case "overview":
										void navigate({ to: "/jobs", replace: true });
										return;
									case "runs":
										void navigate({
											to: "/jobs/runs",
											search: initialJobRunsSearch,
											replace: true,
										});
										return;
									case "errors":
										void navigate({ to: "/jobs/errors", replace: true });
										return;
									case "metrics":
										void navigate({ to: "/jobs/metrics", replace: true });
										return;
									case "schedulers":
										void navigate({
											to: "/jobs/schedulers",
											search: {},
											replace: true,
										});
										return;
								}
							}}
						>
							<TabsList aria-label="Jobs views">
								{TABS.map((value) => (
									<TabsTrigger key={value} value={value}>
										{TAB_LABELS[value]}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>

						{(["full", "icon"] as const).map((form) => (
							<Button
								key={form}
								className={`jobs-layout__enqueue jobs-layout__enqueue--${form}`}
								size={form === "icon" ? "icon" : "default"}
								title={form === "icon" ? "Enqueue job" : undefined}
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={
									handshake.readOnly
										? disabledActionLabel("Enqueue job", READ_ONLY_REASON)
										: "Enqueue job"
								}
								onClick={() => openSheet()}
							>
								<Plus
									size={14}
									aria-hidden="true"
									data-icon={form === "icon" ? undefined : "inline-start"}
								/>
								{form === "icon" ? null : "Enqueue job"}
							</Button>
						))}
					</div>
				)}

				<div className="jobs-layout__page">
					<Outlet />
				</div>

				<EnqueueJobSheet
					open={sheet.open}
					onOpenChange={(open: boolean) => {
						setSheet((current) => ({ ...current, open }));
					}}
					draft={sheet.draft}
				/>
			</div>
		</EnqueueSheetProvider>
	);
};
