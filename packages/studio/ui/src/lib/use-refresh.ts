import { useState } from "react";

export type Refresh = { refresh: () => void; refreshing: boolean };

export const useRefresh = <T>(refetch: () => Promise<T>): Refresh => {
	const [refreshing, setRefreshing] = useState(false);
	const refresh = (): void => {
		setRefreshing(true);
		const settle = (): void => setRefreshing(false);
		void refetch().then(settle, settle);
	};
	return { refresh, refreshing };
};
