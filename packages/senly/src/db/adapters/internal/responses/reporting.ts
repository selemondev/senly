import {
	findReportingValue,
	findReportingValues,
	type ReportingResource,
	type ReportingValue,
} from "@/core/reporting/reporting-values";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export type { ReportingResource, ReportingValue };

export const hydrateReporting = async (
	adapter: DBAdapter | DBTransactionAdapter,
	resource: ReportingResource,
	id: string,
): Promise<ReportingValue | null> => {
	if (!adapter.findOne) return null;
	return findReportingValue(adapter, resource, id);
};

export const hydrateReportingMap = async (
	adapter: DBAdapter | DBTransactionAdapter,
	resource: ReportingResource,
	ids: readonly string[],
): Promise<Map<string, ReportingValue>> => {
	if (ids.length === 0 || !adapter.findMany) {
		return new Map();
	}
	return findReportingValues(adapter, resource, ids);
};
