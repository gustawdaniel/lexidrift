// Stare adresy (zakładki, historia przeglądarki, zainstalowana aplikacja) prowadzą do nowych miejsc.
const MOVED: Record<string, string> = {
	'/songs': '/listen/songs',
	'/stats/tutor': '/settings/ai',
	'/stats/map': '/words/map',
	'/stats/words': '/words',
	'/stats/word': '/words/word',
	'/stats/vocabulary': '/stats/memory',
	'/stats/science': '/stats/mistakes',
	'/stats/calibration': '/stats/scheduler'
};

export function movedTo(url: URL): string | null {
	const path = url.pathname.replace(/\/$/, '');
	if (path === '/grammar') return '/settings/ai';
	const to = MOVED[path];
	return to ? to + url.search + url.hash : null;
}
