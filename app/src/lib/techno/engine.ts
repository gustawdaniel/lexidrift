// Techno ze słówkami — proof of concept.
// Cała muzyka jest syntetyzowana w Web Audio (stopa, hi-hat, clap, bas, riser): zero sampli, zero licencji.
// Głos to nagrania z vocalize (cache w S3). Wszystko renderujemy offline (OfflineAudioContext),
// więc słowa trafiają co do próbki w takty, a wynik można odtworzyć albo zapisać jako WAV.
//
// Jedno słowo = blok taktów (128 BPM: 1 takt = 1,875 s):
//   takt 1     słowo w języku nauki na "raz" (z echem)              — pełny beat
//   takty 2–3  przerwa na przypomnienie: break, bez stopy, riser    — Ty próbujesz sobie przypomnieć
//   takt 4     drop: tłumaczenie                                    — pełny beat + clap
//   takt 5     słowo jeszcze raz
//   takty 6+   zdanie w języku nauki, potem jego tłumaczenie (blok rośnie, gdy zdanie jest długie)

export interface TrackItem {
	word: string;
	wordLang: string;
	translation: string;
	translationLang: string;
	sentence?: string;
	sentenceTranslation?: string;
}

export interface Clip {
	buffer: AudioBuffer;
	at: number; // s
	echo: boolean;
}

export interface TimelineEntry {
	index: number;
	start: number; // s
	end: number;
	recallFrom: number;
	revealAt: number;
	item: TrackItem;
	answerSkipped: boolean;
}

export interface RenderOptions {
	bpm: number;
	sampleRate?: number;
	load: (lang: string, text: string) => Promise<AudioBuffer>;
	// fraction 0–1 dla całego procesu: pobieranie nagrań 0–0.3, render 0.3–1
	onProgress?: (msg: string, fraction?: number) => void;
}

const INTRO_BARS = 4;
// dłuższą odpowiedź (np. pełną definicję w trybie jednojęzycznym) pomijamy w drop
const MAX_ANSWER_SEC = 3.2;
const OUTRO_BARS = 4;
// progresja basu (A-moll): A A F G — po jednym takcie
const BASS_ROOTS = [45, 45, 41, 43];

function midiHz(n: number): number {
	return 440 * 2 ** ((n - 69) / 12);
}

// ---------------- syntezator ----------------

function kick(ctx: BaseAudioContext, out: AudioNode, t: number) {
	const o = ctx.createOscillator();
	const g = ctx.createGain();
	o.frequency.setValueAtTime(150, t);
	o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
	g.gain.setValueAtTime(1, t);
	g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
	o.connect(g).connect(out);
	o.start(t);
	o.stop(t + 0.4);
}

function noise(ctx: BaseAudioContext): AudioBuffer {
	const b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
	const d = b.getChannelData(0);
	for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
	return b;
}

function hat(ctx: BaseAudioContext, out: AudioNode, noiseBuf: AudioBuffer, t: number, open: boolean, level = 0.25) {
	const s = ctx.createBufferSource();
	s.buffer = noiseBuf;
	const f = ctx.createBiquadFilter();
	f.type = 'highpass';
	f.frequency.value = 7500;
	const g = ctx.createGain();
	const len = open ? 0.18 : 0.04;
	g.gain.setValueAtTime(level, t);
	g.gain.exponentialRampToValueAtTime(0.001, t + len);
	s.connect(f).connect(g).connect(out);
	s.start(t, Math.random() * 0.5);
	s.stop(t + len + 0.01);
}

function clap(ctx: BaseAudioContext, out: AudioNode, noiseBuf: AudioBuffer, t: number) {
	const f = ctx.createBiquadFilter();
	f.type = 'bandpass';
	f.frequency.value = 1500;
	f.Q.value = 0.8;
	const g = ctx.createGain();
	g.gain.setValueAtTime(0, t);
	// trzy szybkie uderzenia = "klaśnięcie"
	for (const [dt, v] of [[0, 0.5], [0.012, 0.4], [0.024, 0.6]] as const) {
		g.gain.setValueAtTime(v, t + dt);
		g.gain.exponentialRampToValueAtTime(0.05, t + dt + 0.01);
	}
	g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
	const s = ctx.createBufferSource();
	s.buffer = noiseBuf;
	s.connect(f).connect(g).connect(out);
	s.start(t);
	s.stop(t + 0.25);
}

function bass(ctx: BaseAudioContext, out: AudioNode, t: number, midi: number, dur: number) {
	const o = ctx.createOscillator();
	o.type = 'sawtooth';
	o.frequency.value = midiHz(midi);
	const f = ctx.createBiquadFilter();
	f.type = 'lowpass';
	f.Q.value = 6;
	f.frequency.setValueAtTime(900, t);
	f.frequency.exponentialRampToValueAtTime(180, t + dur);
	const g = ctx.createGain();
	g.gain.setValueAtTime(0.0001, t);
	g.gain.exponentialRampToValueAtTime(0.22, t + 0.005);
	g.gain.exponentialRampToValueAtTime(0.001, t + dur);
	o.connect(f).connect(g).connect(out);
	o.start(t);
	o.stop(t + dur + 0.02);
}

// szum narastający przez przerwę na przypomnienie
function riser(ctx: BaseAudioContext, out: AudioNode, noiseBuf: AudioBuffer, t: number, dur: number) {
	const s = ctx.createBufferSource();
	s.buffer = noiseBuf;
	s.loop = true;
	const f = ctx.createBiquadFilter();
	f.type = 'bandpass';
	f.Q.value = 2;
	f.frequency.setValueAtTime(400, t);
	f.frequency.exponentialRampToValueAtTime(6000, t + dur);
	const g = ctx.createGain();
	g.gain.setValueAtTime(0.0001, t);
	g.gain.exponentialRampToValueAtTime(0.12, t + dur * 0.95);
	g.gain.linearRampToValueAtTime(0, t + dur);
	s.connect(f).connect(g).connect(out);
	s.start(t);
	s.stop(t + dur);
}

// ---------------- układanie ----------------

type BarKind = 'intro' | 'full' | 'break' | 'drop' | 'outro';

interface Plan {
	bars: BarKind[];
	clips: { lang: string; text: string; bar: number; offsetBeats: number; echo: boolean }[];
	timeline: { index: number; startBar: number; endBar: number; recallBar: number; revealBar: number }[];
	skipped: Set<number>; // słowa bez odpowiedzi w drop (za długa)
}

function planTrack(items: TrackItem[], durations: Map<string, number>, barSec: number): Plan {
	const bars: BarKind[] = Array(INTRO_BARS).fill('intro');
	const clips: Plan['clips'] = [];
	const timeline: Plan['timeline'] = [];
	const skipped = new Set<number>();
	const barsFor = (lang: string, text: string | undefined) =>
		text ? Math.max(1, Math.ceil(((durations.get(`${lang}:${text}`) ?? barSec) + 0.3) / barSec)) : 0;

	items.forEach((it, index) => {
		const start = bars.length;
		// słowo: tyle taktów, ile trwa nagranie (zwykle 1), potem 2 takty przerwy na przypomnienie
		const wordBars = barsFor(it.wordLang, it.word);
		clips.push({ lang: it.wordLang, text: it.word, bar: start, offsetBeats: 0, echo: true });
		for (let i = 0; i < wordBars; i++) bars.push('full');
		bars.push('break', 'break');
		const reveal = bars.length;
		// odpowiedź: za długą (np. cała definicja) wycinamy — wtedy na drop wraca samo słowo, a znaczenie da zdanie
		const answerSec = durations.get(`${it.translationLang}:${it.translation}`) ?? 0;
		if (it.translation && answerSec > 0 && answerSec <= MAX_ANSWER_SEC) {
			const n = barsFor(it.translationLang, it.translation);
			clips.push({ lang: it.translationLang, text: it.translation, bar: bars.length, offsetBeats: 0, echo: false });
			bars.push('drop');
			for (let i = 1; i < n; i++) bars.push('full');
			skipped.delete(index);
		} else {
			skipped.add(index);
		}
		clips.push({ lang: it.wordLang, text: it.word, bar: bars.length, offsetBeats: 0, echo: false });
		bars.push(skipped.has(index) ? 'drop' : 'full');
		for (let i = 1; i < wordBars; i++) bars.push('full');
		// zdania: blok rośnie o tyle taktów, ile trwa nagranie — nic na siebie nie nachodzi
		for (const [lang, text] of [[it.wordLang, it.sentence], [it.translationLang, it.sentenceTranslation]] as const) {
			if (!text || !durations.has(`${lang}:${text}`)) continue;
			const n = barsFor(lang, text);
			clips.push({ lang, text, bar: bars.length, offsetBeats: 0, echo: false });
			for (let i = 0; i < n; i++) bars.push('full');
		}
		// blok do pełnych 2 taktów — fraza zawsze kończy się "na raz"
		if ((bars.length - start) % 2) bars.push('full');
		timeline.push({ index, startBar: start, endBar: bars.length, recallBar: start + wordBars, revealBar: reveal });
	});
	for (let i = 0; i < OUTRO_BARS; i++) bars.push('outro');
	return { bars, clips, timeline, skipped };
}

// ---------------- render ----------------

export async function renderTrack(items: TrackItem[], opts: RenderOptions): Promise<{ buffer: AudioBuffer; timeline: TimelineEntry[] }> {
	const beat = 60 / opts.bpm;
	const barSec = beat * 4;
	const sampleRate = opts.sampleRate ?? 32000;

	// 1) nagrania (równolegle, z cache vocalize)
	const texts = new Map<string, { lang: string; text: string }>();
	for (const it of items) {
		for (const [lang, text] of [
			[it.wordLang, it.word],
			[it.translationLang, it.translation],
			[it.wordLang, it.sentence],
			[it.translationLang, it.sentenceTranslation]
		] as const) {
			if (text) texts.set(`${lang}:${text}`, { lang, text });
		}
	}
	opts.onProgress?.(`fetching ${texts.size} voice clips…`, 0);
	const buffers = new Map<string, AudioBuffer>();
	let done = 0;
	await Promise.all(
		[...texts.entries()].map(async ([key, { lang, text }]) => {
			try {
				buffers.set(key, await opts.load(lang, text));
			} catch {
				// brak nagrania: ten fragment będzie cichy
			}
			done++;
			opts.onProgress?.(`fetching voice clips ${done}/${texts.size}…`, (done / texts.size) * 0.3);
		})
	);
	const durations = new Map([...buffers].map(([k, b]) => [k, b.duration]));

	// 2) plan taktów
	const plan = planTrack(items, durations, barSec);
	const total = plan.bars.length * barSec + 2;
	opts.onProgress?.(`rendering ${Math.round(total)} s of music in your browser…`, 0.3);
	const ctx = new OfflineAudioContext(2, Math.ceil(total * sampleRate), sampleRate);
	const noiseBuf = noise(ctx);

	const master = ctx.createDynamicsCompressor();
	master.threshold.value = -10;
	master.ratio.value = 4;
	master.connect(ctx.destination);

	// muzyka idzie przez "duck" — ściszamy ją, gdy mówi głos (sidechain)
	const duck = ctx.createGain();
	duck.connect(master);
	const drums = ctx.createGain();
	drums.gain.value = 0.9;
	drums.connect(duck);
	const bassBus = ctx.createGain();
	bassBus.connect(duck);

	const voice = ctx.createGain();
	voice.gain.value = 1.4;
	voice.connect(master);
	// echo na słowie w języku nauki (ósemka z kropką, 3 powtórzenia)
	const echoIn = ctx.createGain();
	const delay = ctx.createDelay(2);
	delay.delayTime.value = beat * 0.75;
	const fb = ctx.createGain();
	fb.gain.value = 0.35;
	const echoOut = ctx.createGain();
	echoOut.gain.value = 0.5;
	echoIn.connect(delay).connect(fb).connect(delay);
	delay.connect(echoOut).connect(master);

	// 3) bębny i bas, takt po takcie
	plan.bars.forEach((kind, b) => {
		const t0 = b * barSec;
		const root = BASS_ROOTS[b % BASS_ROOTS.length];
		for (let q = 0; q < 4; q++) {
			const t = t0 + q * beat;
			const fullKick = kind === 'full' || kind === 'drop' || (kind === 'intro' && b >= 2) || (kind === 'outro' && b < plan.bars.length - 2);
			if (fullKick) kick(ctx, drums, t);
			if (kind !== 'intro' || b >= 1) hat(ctx, drums, noiseBuf, t + beat / 2, q % 2 === 1, kind === 'break' ? 0.12 : 0.22);
			if (kind !== 'break') hat(ctx, drums, noiseBuf, t, false, 0.08);
			if ((kind === 'drop' || kind === 'full') && (q === 1 || q === 3) && b % 2 === 1) clap(ctx, drums, noiseBuf, t);
			// bas na "pomiędzy" (offbeat) — klasyczny pompujący bas techno
			if (kind === 'full' || kind === 'drop' || (kind === 'outro' && b < plan.bars.length - 2)) {
				bass(ctx, bassBus, t + beat / 2, root, beat * 0.45);
				if (kind === 'drop') bass(ctx, bassBus, t + beat * 0.75, root + 12, beat * 0.2);
			}
		}
		// break: riser przez oba takty przerwy na przypomnienie
		if (kind === 'break' && plan.bars[b - 1] !== 'break') riser(ctx, drums, noiseBuf, t0, barSec * 2);
	});

	// 4) głos + ściszanie muzyki pod nim
	duck.gain.setValueAtTime(1, 0);
	const clips = plan.clips
		.map((c) => ({ ...c, buffer: buffers.get(`${c.lang}:${c.text}`) }))
		.filter((c) => c.buffer)
		.sort((a, b) => a.bar - b.bar);
	for (const c of clips) {
		const at = c.bar * barSec + c.offsetBeats * beat + 0.02;
		const src = ctx.createBufferSource();
		src.buffer = c.buffer!;
		src.connect(voice);
		if (c.echo) src.connect(echoIn);
		src.start(at);
		const end = at + c.buffer!.duration;
		duck.gain.setTargetAtTime(0.35, at - 0.03, 0.02);
		duck.gain.setTargetAtTime(1, end, 0.15);
	}

	// postęp renderu: OfflineAudioContext nie ma zdarzeń postępu, więc zatrzymujemy go co 2% i od razu wznawiamy
	const steps = 50;
	for (let k = 1; k < steps; k++) {
		const at = (total * k) / steps;
		try {
			ctx.suspend(at).then(() => {
				opts.onProgress?.(`rendering ${Math.round(total)} s of music in your browser…`, 0.3 + 0.7 * (k / steps));
				void ctx.resume();
			}).catch(() => undefined);
		} catch {
			break; // przeglądarka bez suspend() w trybie offline — bez paska, ale render działa
		}
	}
	const rendered = await ctx.startRendering();
	const timeline: TimelineEntry[] = plan.timeline.map((e) => ({
		index: e.index,
		start: e.startBar * barSec,
		end: e.endBar * barSec,
		recallFrom: e.recallBar * barSec,
		revealAt: e.revealBar * barSec,
		item: items[e.index],
		answerSkipped: plan.skipped.has(e.index)
	}));
	return { buffer: rendered, timeline };
}

// ---------------- eksport WAV (16-bit PCM) ----------------

export function toWav(buffer: AudioBuffer): Blob {
	const channels = buffer.numberOfChannels;
	const length = buffer.length * channels * 2;
	const out = new DataView(new ArrayBuffer(44 + length));
	const write = (o: number, s: string) => [...s].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
	write(0, 'RIFF');
	out.setUint32(4, 36 + length, true);
	write(8, 'WAVE');
	write(12, 'fmt ');
	out.setUint32(16, 16, true);
	out.setUint16(20, 1, true);
	out.setUint16(22, channels, true);
	out.setUint32(24, buffer.sampleRate, true);
	out.setUint32(28, buffer.sampleRate * channels * 2, true);
	out.setUint16(32, channels * 2, true);
	out.setUint16(34, 16, true);
	write(36, 'data');
	out.setUint32(40, length, true);
	const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
	let o = 44;
	for (let i = 0; i < buffer.length; i++) {
		for (let c = 0; c < channels; c++) {
			const v = Math.max(-1, Math.min(1, data[c][i]));
			out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
			o += 2;
		}
	}
	return new Blob([out], { type: 'audio/wav' });
}
