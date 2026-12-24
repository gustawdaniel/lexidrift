# LexiDrift — Przewodnik po statystykach i metrykach

Aplikacja ma sześć działów: **Learn**, **Write**, **Words**, **Listen**, **Progress**, **Settings**. Statystyki są w `Progress`, a wszystko o pojedynczych słowach w `Words`. Tytuł każdego wykresu jest pytaniem; pod nim bywa wniosek z danych, a instrukcja czytania i metoda są przy wykresie. Rzadziej potrzebne wykresy są pod przyciskiem na dole strony.

---

## 1. System kolorów (3 niezależne kanały bez kolizji znaczeń)

Wykresy rozdzielają kolory tak, aby mózg nigdy nie mylił języka ze stanem pamięci ani kategorią wysiłku (z osobnymi wariantami dla motywów `light`, `dark` i `hacker` w `app/src/app.css`):

1. **Kanał języków (`--viz-en`, `--viz-es`, `--viz-ru`, `--viz-de`, `--viz-pl`)** — zrównoważona jasność percepcyjna, rozróżnialność przy daltonizmie:
   * EN — królewski niebieski, ES — terakota, RU — głęboki teal, DE — ciepła ochra, PL — śliwkowa magenta.
2. **Kanał etapów pamięci (`--stage-*`)** — sekwencja psychologiczna od „kruchego ciepła” (wymaga uwagi) do „spokojnego chłodu” (utrwalone):
   * `Fragile (<1d)` koral → `Young (1–3d)` bursztyn → `Growing (3–7d)` ochra → `Strong (7–21d)` stalowy niebieski → `Mature (21d+)` szałwia/szmaragd.
3. **Kanał rodzaju wysiłku (`--effort-*`)**:
   * `New words` indygo (eksploracja), `Scheduled review` niebieski (główny rytm), `In-session relearn` bursztyn (tarcie/korekta), `Drill / leeches` łupkowy teal (dogrywka).
4. **Kanał rozbieżny (`--viz-pos` / `--viz-neg`)** — niebieski = lepiej niż przewidywał FSRS, ceglana czerwień = gorzej.

---

## 2. Gdzie co jest

| Ekran | Pytanie, na które odpowiada |
|---|---|
| **Progress › Overview** (`/stats`) | Jak idzie i co czeka: główne liczby, aktywność, prognoza z dziennym limitem, porównanie języków. |
| **Progress › Active words** (`/stats/active`) | Które słowa umiesz sam użyć, a które tylko rozumiesz; jak zmienia się luka i jak piszesz. |
| **Progress › Memory** (`/stats/memory`) | Ile słów pamiętasz i jak długo. |
| **Progress › Mistakes** (`/stats/mistakes`) | Skąd biorą się błędy: rodzaje, wpływ poszczególnych czynników, ćwiczenia, zmęczenie, pora dnia. |
| **Progress › Time** (`/stats/time`) | Na co idzie czas i czy odpowiadasz szybciej. |
| **Progress › Scheduler** (`/stats/scheduler`) | Czy FSRS dobrze przewiduje: kalibracja, krzywa zapominania, oceny. |
| **Words › All words** (`/words`) | Tabela słów, domyślnie od największej liczby błędów; historia słowa w `/words/word`. |
| **Words › Mix-ups** (`/words/mix-ups`) | Mylone pary i ich trening. |
| **Words › Frequency map** (`/words/map`) | Ile najczęstszych słów języka już znasz. |

Filtry języka i okresu działają na wszystkie liczby w `Progress`, bo wszystkie są liczone z tego samego logu (`/v2/stats/log`). Stare adresy przekierowuje `app/src/lib/redirects.ts`.

### Słownictwo czynne i bierne

* **Dwa cele.** Najczęstsze słowa (domyślnie pierwsze 2000, ustawiane osobno dla języka) mają być gotowe do użycia: pytania o samo słowo, powrót przy 90% szans przypomnienia. Rzadsze wystarczy rozumieć: pytanie o znaczenie, powrót przy 80%. Kolejność powtórek zależy od szansy względem celu słowa. Słowa funkcyjne zawsze ćwiczą zwroty. Kod: `api/src/v2/srs.ts` (`goalOf`, `RETENTION`, `modeFor`).
* **Dwie pamięci.** Harmonogram ma jedną kartę na słowo, a pomiar odtwarza z odpowiedzi dwie osobne pamięci (`api/src/v2/skills.ts`). Podanie znaczenia liczy się do rozumienia; podanie słowa do obu; nieudane podanie słowa obniża tylko użycie. Liczy się pierwsza odpowiedź dnia. Słowo jest „sprawdzone w użyciu” dopiero po podaniu go w innym dniu niż pierwsze spotkanie.
* **Liczby** to sumy szans przypomnienia, więc: użyję + tylko rozumiem + niesprawdzone w użyciu = rozumiem. Obejmują tylko słowa ćwiczone w aplikacji.
* **Własne teksty** (`/write`): zadanie podaje znaczenia częstych słów z największą luką. Użycie słowa bez podglądania zamyka jego powtórkę, jeśli czekała na dziś; pominięcie nic nie zmienia, a błąd jest zapisany, ale nie skraca odstępu, bo ocenia go model. Słowa w nawiasach `[ ]` to słowa, których brakowało: można je dodać do kolejki. Limit: 30 ocen dziennie. Kod: `api/src/v2/writing.ts`, `assessWriting` w `ai.ts`.

### Zdania: nowe za każdym razem, Twoje tematy, Twoje teksty

* **Nowe zdanie przy każdym powrocie.** Słowo wraca najpierw w zdaniu, którego jeszcze nie widziałeś, potem w widzianym najdawniej. Gdy zostaje najwyżej jedno nowe, następne powstaje w tle (do 12 na słowo, do 80 dziennie na osobę). Kod: `api/src/v2/sentences.ts`.
* **Tematy** (`Settings › Topics I like`): około połowy nowych zdań jest z Twoich tematów, o ile słowo do nich pasuje. Gdy nie pasuje albo zdanie nie przejdzie kontroli, powstaje codzienne. Zdania mają te same kontrole co zwykłe, a dodatkowo najwyżej jedno rzadkie słowo poza ćwiczonym i tematem.
* **Ton** (np. absurdalny humor) dotyczy tylko zdań z tematów. Kontrola ocenia wtedy sam język, nie prawdopodobieństwo treści. Podtekst tak, dosłowność nie; bez prawdziwych osób.
* **Własne teksty.** Poprawione zdania, w których użyłeś zadanego słowa, wracają jako zdania z luką.
* Zdania z tematów i tekstów mają `userId` i widzi je tylko ich autor. Usunięcie tematu przestaje je pokazywać.
* **Stopnie słowa** (`api/src/v2/ladder.ts`): rozumiane → podane na pytanie → podane w nowym zdaniu → użyte we własnym tekście. Liczy się pierwsza odpowiedź dnia, późniejszego niż poznanie słowa, bez podpowiedzi. Treść pytań zapisujemy od 2026-12-24; o wcześniejszych nie zgadujemy, czy zdanie było nowe.
* **Które zdania pomagają**: wynik to odpowiedź przy następnym spotkaniu słowa w innym dniu. Wybór między codziennymi a tematami jest losowy, więc to uczciwa próba na Tobie; zdania z własnych tekstów losowe nie są. Porównanie pojawia się od 20 odpowiedzi w każdej grupie.
* Skąd te decyzje: [`learning-science.md`](learning-science.md).

### Trening mylonych par

* Para powstaje, gdy w ciągu 90 dni co najmniej dwa razy wpiszesz jedno słowo zamiast drugiego.
* Test pokazuje oba słowa obok siebie w zdaniach, w których pasuje tylko jedno. Bezbłędny test przesuwa następny o 1, 3, 7 i 21 dni, za każdym razem z nowymi zdaniami. Błąd zaczyna od początku, cztery bezbłędne testy zamykają parę.
* Dwie nowe pomyłki w zwykłej nauce otwierają parę ponownie.
* Do trzech testów dziennie wchodzi samo między karty; resztę można ćwiczyć na ekranie Mix-ups.
* Odsetek pomyłek = pomyłki w parze / wszystkie odpowiedzi na oba słowa, ostatnie 14 dni obok poprzednich 14. Kod: `api/src/v2/contrast.ts`.

**Usunięte z `Overview` jako szum / duplikaty:**
* `card states` — w LexiDrift v2 wszystkie zapisane karty mają `state = Review` (kroki krótkoterminowe obsługuje kolejka sesji), więc wykres zawsze miał jeden słupek i trzy zera.
* `answer score distribution` — zdublowane z `FSRS ratings`, ponieważ `rating` (`Again/Hard/Good/Easy`) jest deterministycznym progiem na `score`.
* Zagregowane histogramy `S`, `D`, `latency` i słupkowa kalibracja — przeniesione w znacznie głębszej formie (per język, ECDF, phase space, Wilson CI) do odpowiednich zakładek.
* `experiments` — pojawia się wyłącznie wtedy, gdy realnie trwa porównanie ≥ 2 wariantów algorytmu.

---

## 3. Definicje kluczowych metryk i wzorów

* **Retrievability `R` (0–1):** prawdopodobieństwo przypomnienia słowa w danej chwili z krzywej zapominania FSRS (liczone z ułamkowych dób w `api/src/v2/srs.ts`). `Expected known = Σ R`.
* **Memory mass `ΣS` (word-days):** suma stabilności `S` (liczba dni, po których `R` spada do 90%) po wszystkich kartach. Rośnie szybciej niż liczba słów, gdy powtórki się utrwalają.
* **Steady-state review burden (`Σ 1 / max(1, S)`):** teoretyczna liczba powtórek dziennie, jaką generuje obecna talia w stanie ustalonym. Słowo o `S = 0.5d` kosztuje `1.0` powtórki/dzień; słowo o `S = 30d` tylko `0.033`/dzień.
* **Stability growth factor (`S_after / S_before`):** mnożnik stabilności na poprawnych powtórkach FSRS (`committed && ok`). Wartości `> 2×` oznaczają bardzo wydajne rozkładanie powtórek w czasie.
* **Daily net `ΔS`:** `Σ (S_after − S_before)` po wszystkich aktualizacjach FSRS danego dnia. Wartość ujemna oznacza dzień, w którym lapses zjadły więcej stabilności niż przybyło.
* **Kategorie wysiłku (`src`):**
  * `new` (0) — nauka nowego słowa (przed pierwszym wejściem do Review),
  * `review` (1) — zaplanowana pierwsza próba powtórki FSRS (`committed`),
  * `relearn` (2) — powtórne próby w ramach normalnej sesji (po błędzie),
  * `drill` (3) — dogrywki (`leeches` / `today` practice, bez wpływu na FSRS).
* **Session fatigue curve:** podział odpowiedzi na ciągłe bloki nauki rozdzielone przerwą `> 20 min`, następnie trafność i mediana czasu wg numeru odpowiedzi w bloku (`1–15`, `16–30`, `31–50`, `51–80`, `81–120`, `120+`). Wskazuje moment, w którym spada skupienie i warto zrobić przerwę.
* **Kalibracja FSRS (`O − E`, `z`, Brier, log-loss):**
  * `O = Σ y_i`, `E = Σ R_i`, `σ = √(Σ R_i(1 − R_i))`, `z = (O − E) / σ` (`|z| < 2` mieści się w szumie losowym).
  * `Brier = mean((R_i − y_i)²)` (`0` = ideał, `0.25` = rzut monetą).
  * `log-loss = −mean(y_i ln R_i + (1 − y_i) ln(1 − R_i))`.
  * Przedziały ufności na wykresach: **95% przedział Wilsona**.

---

## 4. Eksport surowych danych (pandas / R / DuckDB)

Na ekranach `Progress` i `Words` dostępne są przyciski `csv` i `json` (z `/v2/stats/log`, do 100 000 najnowszych odpowiedzi). Kolumny CSV:

`time, lang, word, rank, mode, source, correct, ms, median_ms, hint, R_before, committed, score, rating, elapsed_days, S_before, S_after, D_before, attempt, gap_cards, answer_len`
