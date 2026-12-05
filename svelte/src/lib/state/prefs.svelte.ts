import { load, save } from './storage';

// Ustawienia tylko w tej przeglądarce
class Prefs {
	// automatyczne czytanie: słowo przy nowej karcie i rozpoznaniu, poprawna odpowiedź + zdanie po sprawdzeniu
	autoRead = $state<boolean>(load('ld.autoRead', true));

	setAutoRead(value: boolean) {
		this.autoRead = value;
		save('ld.autoRead', value);
	}
}

export const prefs = new Prefs();
