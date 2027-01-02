import type { StudyMix } from './state/api';

type Part = 'words' | 'write' | 'listen';
const PARTS: Part[] = ['words', 'write', 'listen'];

// Jeden udział się zmienia, dwa pozostałe oddają albo biorą czas w swojej dotychczasowej proporcji
export function shareOut(mix: StudyMix, part: Part, value: number): StudyMix {
	const share = Math.min(1, Math.max(0, value));
	const [a, b] = PARTS.filter((p) => p !== part);
	const rest = mix[a] + mix[b];
	const first = (1 - share) * (rest > 0 ? mix[a] / rest : 0.5);
	return { ...mix, [part]: share, [a]: first, [b]: 1 - share - first };
}
