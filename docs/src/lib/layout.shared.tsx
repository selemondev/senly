import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName, gitRepositoryUrl } from "./shared";

export function baseOptions(): BaseLayoutProps {
	return {
		nav: {
			title: appName,
		},
		githubUrl: gitRepositoryUrl,
	};
}
