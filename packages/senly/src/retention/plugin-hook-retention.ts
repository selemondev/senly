import type { RetentionPurgeStep } from "./index";

const DAY_MS = 24 * 60 * 60 * 1000;

export const pluginHookFailuresStep: RetentionPurgeStep = {
	name: "plugin_hook_failures",
	label: "failed plugin hook rows",
	purgeBatch: (ctx, params) =>
		ctx.internalAdapter.deleteExpiredPluginHookFailures(
			new Date(
				params.now.getTime() - params.retention.pluginHookFailureDays * DAY_MS,
			),
			params.limit,
		),
};
