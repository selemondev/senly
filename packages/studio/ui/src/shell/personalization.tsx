import { Dialog, DialogContent, DialogTitle } from "@senly/ui/react/dialog";
import type { ReactElement, RefObject } from "react";

import type { Theme, ThemePreference } from "../lib/theme";

const PALETTES: Record<
	Theme,
	{ bg: string; rail: string; line: string; text: string; accent: string }
> = {
	light: {
		bg: "#ffffff",
		rail: "#f7f7f8",
		line: "#e6e6e9",
		text: "#c8c8cf",
		accent: "#ff5800",
	},
	dark: {
		bg: "#131316",
		rail: "#19191d",
		line: "#2b2b34",
		text: "#3d3d47",
		accent: "#ff5800",
	},
};

const OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
	{ value: "system", label: "System" },
];

const PreviewPane = ({ theme }: { theme: Theme }): ReactElement => {
	const palette = PALETTES[theme];
	return (
		<span
			className="studio-theme-card__pane"
			data-theme={theme}
			style={{ background: palette.bg }}
		>
			<span
				className="studio-theme-card__rail"
				style={{ background: palette.rail, borderColor: palette.line }}
			>
				<span
					className="studio-theme-card__chip"
					style={{ background: palette.accent }}
				/>
				{[0, 1, 2, 3].map((row) => (
					<span
						key={row}
						className="studio-theme-card__line"
						style={{ background: palette.text }}
					/>
				))}
			</span>
			<span className="studio-theme-card__body">
				{[0, 1, 2, 3, 4].map((row) => (
					<span
						key={row}
						className="studio-theme-card__row"
						style={{ borderColor: palette.line }}
					>
						<span
							className="studio-theme-card__cell"
							style={{ background: palette.text }}
						/>
						<span
							className="studio-theme-card__cell studio-theme-card__cell--wide"
							style={{ background: palette.text }}
						/>
					</span>
				))}
			</span>
		</span>
	);
};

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
			<DialogTitle>Personalization</DialogTitle>

			<section className="studio-personalization__section">
				<h3 className="studio-personalization__heading">Themes</h3>
				<div className="studio-theme-cards">
					{OPTIONS.map((option) => (
						<button
							key={option.value}
							type="button"
							className="studio-theme-card"
							aria-pressed={preference === option.value}
							data-selected={preference === option.value ? "true" : undefined}
							onClick={() => {
								onSelectTheme(option.value);
							}}
						>
							<span className="studio-theme-card__preview">
								{option.value === "system" ? (
									<>
										<PreviewPane theme="light" />
										<PreviewPane theme="dark" />
									</>
								) : (
									<PreviewPane theme={option.value} />
								)}
							</span>
							<span className="studio-theme-card__label">{option.label}</span>
						</button>
					))}
				</div>
			</section>
		</DialogContent>
	</Dialog>
);
