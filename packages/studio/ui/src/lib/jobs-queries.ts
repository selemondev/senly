import type {
	InfiniteData,
	UseInfiniteQueryResult,
	UseMutationResult,
	UseQueryResult,
} from "@tanstack/react-query";
import {
	keepPreviousData,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type {
	ActivityQuery,
	BulkInput,
	BulkResult,
	CleanInput,
	CleanResult,
	EnqueueInput,
	JobDetail,
	JobErrors,
	JobLogs,
	JobRef,
	JobSchedulers,
	JobsActivity,
	JobsMetrics,
	JobsOverview,
	QueueSummary,
	RemovedJob,
	RunList,
	RunListQueryInput,
} from "../../../src/lanes/jobs/contract";
import { useSession } from "../shell/session";
import type { JobsClient } from "./jobs-client";
import { createJobsClient, JobsLaneError } from "./jobs-client";
import { isStaleJobWrite } from "./jobs-errors";
import { retryTransportOnly } from "./queries";
import type { MutationSurface } from "./queries";

export const jobsKeys = {
	all: (clientId: string): unknown[] => ["jobs", clientId],
	overview: (clientId: string): unknown[] => ["jobs", clientId, "overview"],
	runs: (
		clientId: string,
		query: Omit<RunListQueryInput, "cursor">,
	): unknown[] => ["jobs", clientId, "runs", query],
	activity: (clientId: string, query: ActivityQuery): unknown[] => [
		"jobs",
		clientId,
		"activity",
		query,
	],
	metrics: (clientId: string): unknown[] => ["jobs", clientId, "metrics"],
	errors: (clientId: string): unknown[] => ["jobs", clientId, "errors"],
	schedulers: (clientId: string): unknown[] => ["jobs", clientId, "schedulers"],
	job: (clientId: string, queue: string, id: string): unknown[] => [
		"jobs",
		clientId,
		"job",
		queue,
		id,
	],
	logs: (clientId: string, queue: string, id: string): unknown[] => [
		"jobs",
		clientId,
		"job",
		queue,
		id,
		"logs",
	],
};

const LIVE_POLL_MS = 1_000;
const QUEUE_POLL_MS = 5_000;
const INSIGHT_POLL_MS = 30_000;

export const useJobsClient = (): JobsClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the jobs pages require a paired session");
	}
	return createJobsClient(session.client, session.pairing);
};

export const useJobsAvailable = (): boolean | undefined => {
	const client = useJobsClient();
	const probe = useQuery({
		queryKey: jobsKeys.overview(client.id),
		queryFn: ({ signal }) => client.fetchOverview(signal),
		select: () => true,
		staleTime: 60_000,
		retry: retryTransportOnly,
	});
	if (probe.data === true) return true;
	if (
		probe.error instanceof JobsLaneError &&
		probe.error.code === "jobs_unavailable"
	) {
		return false;
	}
	return undefined;
};

export const useJobsOverview = (): UseQueryResult<JobsOverview, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.overview(client.id),
		queryFn: ({ signal }) => client.fetchOverview(signal),
		staleTime: QUEUE_POLL_MS,
		refetchInterval: QUEUE_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobRuns = (
	query: Omit<RunListQueryInput, "cursor">,
): UseInfiniteQueryResult<InfiniteData<RunList, string | null>, Error> => {
	const client = useJobsClient();
	return useInfiniteQuery<
		RunList,
		Error,
		InfiniteData<RunList, string | null>,
		unknown[],
		string | null
	>({
		queryKey: jobsKeys.runs(client.id, query),
		queryFn: ({ pageParam, signal }) =>
			client.fetchRuns(
				pageParam === null ? query : { ...query, cursor: pageParam },
				signal,
			),
		initialPageParam: null,
		getNextPageParam: (last) =>
			last.hasMore && last.nextCursor !== null ? last.nextCursor : undefined,
		placeholderData: keepPreviousData,
		staleTime: QUEUE_POLL_MS,
		refetchInterval: (current) =>
			(current.state.data?.pages.length ?? 0) > 1 ? false : QUEUE_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobsActivity = (
	query: ActivityQuery = {},
): UseQueryResult<JobsActivity, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.activity(client.id, query),
		queryFn: ({ signal }) => client.fetchActivity(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 10_000,
		refetchInterval: INSIGHT_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobsMetrics = (): UseQueryResult<JobsMetrics, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.metrics(client.id),
		queryFn: ({ signal }) => client.fetchMetrics(signal),
		staleTime: 10_000,
		refetchInterval: INSIGHT_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobErrors = (): UseQueryResult<JobErrors, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.errors(client.id),
		queryFn: ({ signal }) => client.fetchErrors(signal),
		staleTime: 10_000,
		refetchInterval: INSIGHT_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobSchedulers = (): UseQueryResult<JobSchedulers, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.schedulers(client.id),
		queryFn: ({ signal }) => client.fetchSchedulers(signal),
		staleTime: QUEUE_POLL_MS,
		refetchInterval: QUEUE_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJob = (
	queue: string,
	id: string,
	enabled = true,
): UseQueryResult<JobDetail, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.job(client.id, queue, id),
		queryFn: ({ signal }) => client.getJob(queue, id, signal),
		enabled,
		staleTime: LIVE_POLL_MS,
		refetchInterval: (current) =>
			current.state.data?.state === "active" ? LIVE_POLL_MS : QUEUE_POLL_MS,
		retry: retryTransportOnly,
	});
};

export const useJobLogs = (
	queue: string,
	id: string,
	options: { enabled: boolean; live: boolean },
): UseQueryResult<JobLogs, Error> => {
	const client = useJobsClient();
	return useQuery({
		queryKey: jobsKeys.logs(client.id, queue, id),
		queryFn: ({ signal }) => client.getJobLogs(queue, id, signal),
		enabled: options.enabled,
		staleTime: LIVE_POLL_MS,
		refetchInterval: options.live ? LIVE_POLL_MS : false,
		retry: retryTransportOnly,
	});
};

const useJobsWrite = <TData, TVariables>(
	write: (client: JobsClient, variables: TVariables) => Promise<TData>,
	surface: MutationSurface = "toast",
): UseMutationResult<TData, Error, TVariables> => {
	const client = useJobsClient();
	const queryClient = useQueryClient();
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: jobsKeys.all(client.id) });
	return useMutation({
		mutationFn: (variables: TVariables) => write(client, variables),
		meta: { surface, shown },
		onSuccess: refresh,
		onError: (error) => {
			if (isStaleJobWrite(error)) void refresh();
		},
	});
};

export const useRetryJob = (): UseMutationResult<JobDetail, Error, JobRef> =>
	useJobsWrite((client, ref: JobRef) => client.retryJob(ref));

export const usePromoteJob = (): UseMutationResult<JobDetail, Error, JobRef> =>
	useJobsWrite((client, ref: JobRef) => client.promoteJob(ref));

export const useRemoveJob = (): UseMutationResult<RemovedJob, Error, JobRef> =>
	useJobsWrite((client, ref: JobRef) => client.removeJob(ref));

export const useBulkJobs = (): UseMutationResult<
	BulkResult,
	Error,
	BulkInput
> =>
	useJobsWrite((client, input: BulkInput) => client.bulkJobs(input), "caller");

export const usePauseQueue = (
	surface: MutationSurface = "toast",
): UseMutationResult<QueueSummary, Error, string> =>
	useJobsWrite((client, queue: string) => client.pauseQueue(queue), surface);

export const useResumeQueue = (
	surface: MutationSurface = "toast",
): UseMutationResult<QueueSummary, Error, string> =>
	useJobsWrite((client, queue: string) => client.resumeQueue(queue), surface);

export type CleanQueueVariables = { queue: string } & CleanInput;

export const useCleanQueue = (): UseMutationResult<
	CleanResult,
	Error,
	CleanQueueVariables
> =>
	useJobsWrite((client, { queue, ...input }: CleanQueueVariables) =>
		client.cleanQueue(queue, input),
	);

export const useEnqueueJob = (
	surface: MutationSurface,
): UseMutationResult<JobRef, Error, EnqueueInput> =>
	useJobsWrite(
		(client, input: EnqueueInput) => client.enqueueJob(input),
		surface,
	);

export type RunSchedulerVariables = { queue: string; key: string };

export const useRunScheduler = (): UseMutationResult<
	JobRef,
	Error,
	RunSchedulerVariables
> =>
	useJobsWrite((client, { queue, key }: RunSchedulerVariables) =>
		client.runScheduler(queue, key),
	);
