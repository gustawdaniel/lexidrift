export interface Sort {
	k: string;
	asc: boolean;
}
// drugi klik odwraca kolejność; ascByDefault = kolumny, w których najpierw chce się widzieć najmniejsze
export const toggleSort = (cur: Sort, k: string, ascByDefault: string[]): Sort => (cur.k === k ? { k, asc: !cur.asc } : { k, asc: ascByDefault.includes(k) });
export const arrowOf = (cur: Sort, k: string) => (cur.k === k ? (cur.asc ? ' ↑' : ' ↓') : '');
