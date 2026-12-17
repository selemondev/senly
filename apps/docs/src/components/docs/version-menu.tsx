"use client";

import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "fumadocs-ui/components/ui/popover";
import { Check, ChevronDown } from "lucide-react";

import { CURRENT_DOCS_VERSION, DOCS_VERSIONS } from "../../lib/versions";

export function VersionMenu() {
	return (
		<Popover>
			<PopoverTrigger
				data-version-trigger=""
				aria-label={`Senly ${CURRENT_DOCS_VERSION}, change version`}
			>
				{CURRENT_DOCS_VERSION}
				<ChevronDown aria-hidden="true" />
			</PopoverTrigger>
			<PopoverContent align="end" sideOffset={6} data-version-menu="">
				<p data-version-heading="">Senly version</p>
				<ul>
					{DOCS_VERSIONS.map((version) => {
						const current = version.label === CURRENT_DOCS_VERSION;
						return (
							<li key={version.label}>
								<a
									href={version.href}
									aria-current={current ? "page" : undefined}
									data-active={current}
								>
									{version.label}
									{current ? <span data-version-tag="">Latest</span> : null}
									{current ? <Check aria-hidden="true" /> : null}
								</a>
							</li>
						);
					})}
				</ul>
				<p data-version-note="">
					Every Senly package, these docs and the API share one version.
				</p>
			</PopoverContent>
		</Popover>
	);
}
