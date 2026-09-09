import { spawn } from "node:child_process";

const platformOpener = (): string => {
	if (process.platform === "darwin") return "open";
	if (process.platform === "win32") return "cmd";
	return "xdg-open";
};

const platformArgs = (command: string, url: string): string[] =>
	command === "cmd" ? ["/c", "start", "", url] : [url];

export type BrowserOpener = { open(url: string): Promise<void> };

const runSpawn = (cmd: string, args: string[]): Promise<unknown> => {
	const { promise, resolve, reject } = Promise.withResolvers<unknown>();
	const child = spawn(cmd, args, { stdio: "ignore", detached: true });
	child.once("error", reject);
	child.once("spawn", () => resolve(undefined));
	return promise;
};

export const createBrowserOpener = (
	spawnCommand: (cmd: string, args: string[]) => Promise<unknown> = runSpawn,
): BrowserOpener => ({
	open: async (url) => {
		const command = platformOpener();
		await spawnCommand(command, platformArgs(command, url));
	},
});

export const openBrowser = async (url: string): Promise<void> => {
	await createBrowserOpener().open(url);
};
