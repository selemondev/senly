import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { Kbd } from "@senly/ui/react/kbd";
import { Search, X } from "lucide-react";
import type { ReactElement, RefObject } from "react";

import type { SearchBox } from "../../lib/search-term";

export const ListSearch = ({
	box,
	inputRef,
	placeholder,
	label,
	identifier = false,
	maxLength,
	shortcut,
}: {
	box: SearchBox;
	inputRef: RefObject<HTMLInputElement | null>;
	placeholder: string;
	label: string;
	identifier?: boolean;
	maxLength?: number;
	shortcut?: string;
}): ReactElement => (
	<InputGroup className="domain-search">
		<InputGroupInput
			ref={inputRef}
			value={box.term}
			placeholder={placeholder}
			aria-label={label}
			aria-keyshortcuts={shortcut}
			autoComplete="off"
			spellCheck={false}
			translate={identifier ? "no" : undefined}
			maxLength={maxLength}
			onChange={(event) => box.change(event.target.value)}
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Enter") box.submit();
				if (event.key === "Escape" && box.term !== "") {
					event.preventDefault();
					event.stopPropagation();
					box.clear();
				}
			}}
		/>
		<InputGroupAddon>
			<Search aria-hidden="true" />
		</InputGroupAddon>
		{box.term === "" ? (
			shortcut ? (
				<InputGroupAddon
					align="inline-end"
					className="studio-shortcut"
					aria-hidden="true"
				>
					<Kbd>{shortcut}</Kbd>
				</InputGroupAddon>
			) : null
		) : (
			<InputGroupAddon align="inline-end">
				<InputGroupButton
					size="icon-xs"
					aria-label="Clear search"
					onClick={() => {
						box.clear();
						inputRef.current?.focus();
					}}
				>
					<X aria-hidden="true" />
				</InputGroupButton>
			</InputGroupAddon>
		)}
	</InputGroup>
);
