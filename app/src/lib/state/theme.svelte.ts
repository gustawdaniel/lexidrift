import { load, save } from './storage';

export type Theme = 'light' | 'dark' | 'hacker';
export const THEMES: Theme[] = ['light', 'dark', 'hacker'];

// app.html ustawia zapisany motyw przed pierwszym malowaniem; light nie ma atrybutu
class ThemeState {
	value = $state<Theme>(THEMES.includes(load('ld.theme', 'light')) ? load('ld.theme', 'light') : 'light');

	set(theme: Theme) {
		this.value = theme;
		save('ld.theme', theme);
		if (theme === 'light') delete document.documentElement.dataset.theme;
		else document.documentElement.dataset.theme = theme;
	}

	cycle() {
		this.set(THEMES[(THEMES.indexOf(this.value) + 1) % THEMES.length]);
	}
}

export const theme = new ThemeState();
