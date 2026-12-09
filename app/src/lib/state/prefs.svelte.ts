import { load, save } from './storage';
import type { RuKeyboardMode } from '../russianKeyboard';

// Ustawienia tylko w tej przeglądarce
class Prefs {
	// automatyczne czytanie: słowo przy nowej karcie i rozpoznaniu, poprawna odpowiedź + zdanie po sprawdzeniu
	autoRead = $state<boolean>(load('ld.autoRead', true));

	// dzienny cel w minutach (pasek postępu)
	dailyMinutes = $state<number>(load('ld.dailyMinutes', 20));

	// tryb klawiatury dla odpowiedzi po rosyjsku
	ruKeyboard = $state<RuKeyboardMode>(load<RuKeyboardMode>('ld.ruKeyboard', 'phonetic'));

	// czy panel klikalnej klawiatury rosyjskiej na desktopie jest rozwinięty
	ruKeyboardOpen = $state<boolean>(load<boolean>('ld.ruKeyboardOpen', true));

	setDailyMinutes(value: number) {
		this.dailyMinutes = value;
		save('ld.dailyMinutes', value);
	}

	setAutoRead(value: boolean) {
		this.autoRead = value;
		save('ld.autoRead', value);
	}

	setRuKeyboard(mode: RuKeyboardMode) {
		this.ruKeyboard = mode;
		save('ld.ruKeyboard', mode);
	}

	setRuKeyboardOpen(open: boolean) {
		this.ruKeyboardOpen = open;
		save('ld.ruKeyboardOpen', open);
	}
}

export const prefs = new Prefs();
