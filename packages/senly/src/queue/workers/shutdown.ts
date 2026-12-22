import type { Worker } from "bullmq";

const REDIS_RECONNECT_GRACE_MS = 1_500;

export const shutdownWorker = async (worker: Worker): Promise<void> => {
	try {
		const backend = worker.getBackend();
		if (backend.blockingConnection?.status !== "ready") return;
		const client = await backend.blockingClient;
		if (
			!client ||
			client.isCluster ||
			!["reconnecting", "connecting", "connect"].includes(client.status)
		)
			return;

		await worker.pause(true);
		if (client.status === "ready" || client.status === "end") return;
		await new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				client.removeListener("ready", finish);
				client.removeListener("end", finish);
				resolve();
			};
			const timer = setTimeout(finish, REDIS_RECONNECT_GRACE_MS).unref();
			client.once("ready", finish);
			client.once("end", finish);
		});
	} finally {
		await worker.close();
	}
};
