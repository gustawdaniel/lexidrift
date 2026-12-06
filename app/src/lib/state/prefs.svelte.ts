import { load, save } from './storage';

// Ustawienia tylko w tej przeglądarce
class Prefs {
	// automatyczne czytanie: słowo przy nowej karcie i rozpoznaniu, poprawna odpowiedź + zdanie po sprawdzeniu
	autoRead = $state<boolean>(load('ld.autoRead', true));

	// dzienny cel w minutach (pasek postępu)
	dailyMinutes = $state<number>(load('ld.dailyMinutes', 20));

	setDailyMinutes(value: number) {
		this.dailyMinutes = value;
		save('ld.dailyMinutes', value);
	}

	setAutoRead(value: boolean) {
		this.autoRead = value;
		save('ld.autoRead', value);
	}
}

export const prefs = new Prefs();
