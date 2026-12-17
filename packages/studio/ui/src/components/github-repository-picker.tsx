import { Button } from "@senly/ui/react/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/react/combobox";
import type { ReactElement } from "react";

import type { GithubRepository } from "../../../src/lanes/domain/contract";
import { DomainLaneError } from "../lib/domain-client";
import { useGithubRepositories } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";

export const SEARCH_REPOSITORIES = "Search repositories";
export const PERSONAL_ACCOUNT = "Personal account";
export const GITHUB_NOT_CONFIGURED =
	"Add the github plugin to createSenly to pick a repository.";
export const NO_REPOSITORIES =
	"No repositories the GitHub credential can administer. Give the GitHub token or app admin access to a repository, then come back.";
export const REPOSITORIES_FAILED = "Couldn't load the GitHub repositories.";

export type RepositoryChoice = {
	key: string;
	repository: GithubRepository | null;
};

export const repositoryKey = (owner: string, name: string): string =>
	`${owner}/${name}`;

const sameRepositoryKey = (left: string, right: string): boolean =>
	left.toLowerCase() === right.toLowerCase();

export const storedRepositoryKey = (
	owner: string,
	repository: string,
): string | null =>
	owner.trim() === "" || repository.trim() === ""
		? null
		: repositoryKey(owner.trim(), repository.trim());

export type SplitRepositoryKey = {
	owner: string;
	repository: string;
};

export const splitRepositoryKey = (key: string | null): SplitRepositoryKey => {
	if (key === null) return { owner: "", repository: "" };
	const slash = key.indexOf("/");
	return slash === -1
		? { owner: "", repository: key }
		: { owner: key.slice(0, slash), repository: key.slice(slash + 1) };
};

export const repositoryChoices = (
	rows: readonly GithubRepository[],
	stored: string | null,
): RepositoryChoice[] => {
	const choices = rows.map((repository): RepositoryChoice => ({
		key: repositoryKey(repository.owner, repository.name),
		repository,
	}));
	if (
		stored !== null &&
		!choices.some((choice) => sameRepositoryKey(choice.key, stored))
	) {
		choices.push({ key: stored, repository: null });
	}
	return choices;
};

export const isPersonalRepository = (
	repository: GithubRepository | null | undefined,
): boolean => repository?.ownerType === "User";

export const seatWarning = (
	repository: GithubRepository | null | undefined,
): string | null =>
	repository?.private === true &&
	repository.ownerType === "Organization" &&
	repository.paidPlan === true
		? `Each customer takes a paid seat in ${repository.owner}.`
		: null;

export type RepositoryFieldState = {
	value: string | null;
	note: { kind: "unlisted" | "stored"; key: string } | null;
	seat: string | null;
};

export type RepositoryFieldInput = {
	owner: string;
	repository: string;
	rows: readonly GithubRepository[] | undefined;
	failed: boolean;
};

export const repositoryFieldState = (
	input: RepositoryFieldInput,
): RepositoryFieldState => {
	const stored = storedRepositoryKey(input.owner, input.repository);
	if (stored === null) return { value: null, note: null, seat: null };
	if (input.failed) {
		return { value: stored, note: { kind: "stored", key: stored }, seat: null };
	}
	if (input.rows === undefined)
		return { value: stored, note: null, seat: null };
	const listed = input.rows.find((row) =>
		sameRepositoryKey(repositoryKey(row.owner, row.name), stored),
	);
	return listed === undefined
		? { value: stored, note: { kind: "unlisted", key: stored }, seat: null }
		: {
				value: repositoryKey(listed.owner, listed.name),
				note: null,
				seat: seatWarning(listed),
			};
};

export const isGithubNotConfigured = (error: Error | null): boolean =>
	error instanceof DomainLaneError && error.code === "github_not_configured";

export const repositoriesFailure = (error: Error): string =>
	error instanceof DomainLaneError &&
	error.code === "github_repositories_unavailable"
		? error.message
		: REPOSITORIES_FAILED;

export const GithubRepositoryPicker = ({
	name,
	value,
	invalid,
	disabled,
	onValueChange,
}: {
	name: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	onValueChange: (key: string | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const repositories = useGithubRepositories(client);

	if (repositories.error !== null) {
		if (isGithubNotConfigured(repositories.error)) {
			return (
				<p className="price-sheet__notice" role="status">
					{GITHUB_NOT_CONFIGURED}
				</p>
			);
		}
		return (
			<div className="price-sheet__notice" role="status">
				<span>{repositoriesFailure(repositories.error)}</span>
				<Button
					data-action-tone="info"
					variant="outline"
					size="sm"
					onClick={() => {
						void repositories.refetch();
					}}
				>
					Retry
				</Button>
			</div>
		);
	}

	const choices = repositoryChoices(repositories.data?.data ?? [], value);
	if (repositories.data !== undefined && choices.length === 0) {
		return (
			<p className="price-sheet__notice" role="status">
				{NO_REPOSITORIES}
			</p>
		);
	}

	const byKey = new Map(choices.map((choice) => [choice.key, choice]));
	return (
		<Combobox
			items={choices.map((choice) => choice.key)}
			value={value}
			disabled={disabled || repositories.isPending}
			onValueChange={(next: string | null) => onValueChange(next)}
		>
			<ComboboxInput
				name={name}
				aria-label="Repository"
				aria-invalid={invalid || undefined}
				aria-busy={repositories.isPending || undefined}
				translate="no"
				placeholder={
					repositories.isPending ? "Loading repositories…" : SEARCH_REPOSITORIES
				}
				autoComplete="off"
				spellCheck={false}
			/>
			<ComboboxContent>
				<ComboboxEmpty>No repository matches that name.</ComboboxEmpty>
				<ComboboxList>
					{(key: string) => {
						const personal = isPersonalRepository(byKey.get(key)?.repository);
						return (
							<ComboboxItem key={key} value={key} disabled={personal}>
								<span className="price-sheet__option">
									<span translate="no">{key}</span>
									{personal ? (
										<span className="price-sheet__option-hint">
											{PERSONAL_ACCOUNT}
										</span>
									) : null}
								</span>
							</ComboboxItem>
						);
					}}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
};
