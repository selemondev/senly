import { Button } from "@senly/ui/react/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/react/dialog";
import { Check } from "lucide-react";
import type { ReactElement, RefObject } from "react";

import type { Theme, ThemePreference } from "../lib/theme";

const OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
	{ value: "system", label: "System" },
];

const PreviewPane = ({ theme }: { theme: Theme }): ReactElement => (
	<span className="studio-theme-card__pane" data-senly-theme={theme}>
		<span className="studio-theme-card__rail">
			<span className="studio-theme-card__chip" />
			{[0, 1, 2, 3].map((row) => (
				<span key={row} className="studio-theme-card__line" />
			))}
		</span>
		<span className="studio-theme-card__body">
			{[0, 1, 2, 3, 4].map((row) => (
				<span key={row} className="studio-theme-card__row">
					<span className="studio-theme-card__cell" />
					<span className="studio-theme-card__cell studio-theme-card__cell--wide" />
				</span>
			))}
		</span>
	</span>
);

export const PersonalizationDialog = ({
	open,
	onOpenChange,
	preference,
	onSelectTheme,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	preference: ThemePreference;
	onSelectTheme: (next: ThemePreference) => void;
	finalFocus: RefObject<HTMLElement | null>;
}): ReactElement => (
	<Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="studio-personalization" finalFocus={finalFocus}>
			<DialogTitle>Appearance</DialogTitle>
			<div className="studio-theme-cards" role="group" aria-label="Theme">
				{OPTIONS.map(({ value, label }) => (
					<Button
						key={value}
						type="button"
						variant="ghost"
						className="studio-theme-card"
						aria-pressed={preference === value}
						onClick={() => onSelectTheme(value)}
					>
						<span className="studio-theme-card__preview" aria-hidden="true">
							{value === "system" ? (
								<>
									<PreviewPane theme="light" />
									<PreviewPane theme="dark" />
								</>
							) : (
								<PreviewPane theme={value} />
							)}
						</span>
						<span className="studio-theme-card__label">
							{label}
							{preference === value && <Check aria-hidden="true" />}
						</span>
					</Button>
				))}
			</div>
		</DialogContent>
	</Dialog>
);
