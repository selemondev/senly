import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { Search, X } from "lucide-react";
import type { RefObject } from "react";

export function ChangelogSearch({
	search,
	label,
	query,
	onChange,
}: {
	search: RefObject<HTMLInputElement | null>;
	label: string;
	query: string;
	onChange: (value: string) => void;
}) {
	function clearSearch() {
		onChange("");
		search.current?.focus({ preventScroll: true });
	}
	return (
		<InputGroup className="group/search">
			<InputGroupAddon>
				<Search
					aria-hidden="true"
					className="size-4 group-focus-within/search:text-brand-text"
				/>
			</InputGroupAddon>
			<InputGroupInput
				ref={search}
				role="searchbox"
				inputMode="search"
				autoComplete="off"
				spellCheck={false}
				onKeyDown={(event) => {
					if (
						event.key === "Escape" &&
						query &&
						!event.nativeEvent.isComposing
					) {
						event.preventDefault();
						clearSearch();
					}
				}}
				placeholder={label}
				aria-label={label}
				value={query}
				onChange={(event) => {
					onChange(event.target.value);
				}}
			/>
			{query && (
				<InputGroupAddon align="inline-end">
					<InputGroupButton
						size="icon-xs"
						aria-label="Clear search"
						onClick={clearSearch}
					>
						<X aria-hidden="true" />
					</InputGroupButton>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}
