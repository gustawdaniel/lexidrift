# LexiDrift — Przewodnik po statystykach i metrykach

Sekcja `/stats` jest podzielona na 5 zakładek bez powielania wykresów. Każdy główny wykres ma w prawym górnym rogu przycisk `?` z krótką instrukcją **Why / How to read / Action**.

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

## 2. Architektura zakładek (i co celowo usunięto)

| Zakładka | Pytanie, na które odpowiada |
|---|---|
| **Overview** (`/stats`) | Szybki kokpit: KPI, automatyczne sygnały behawioralne, aktywność, prognoza powtórek, rytm dobowy, krzywa zapominania, spacing w sesji, najtrudniejsze słowa i pokrycie list frekwencyjnych. |
| **Vocabulary & dynamics** (`/stats/vocabulary`) | Gdzie idzie czas (normalna nauka vs dogrywki), dynamika budowania słownictwa (`words`, `ΣS`, `ΔS`, `daily accuracy`), lejek opanowania, przestrzeń fazowa FSRS (`S × D`), krzywa zmęczenia w sesji, ECDF `D` i `S`, mnożniki `S_after / S_before` i kohorty akwizycji. |
| **Response time** (`/stats/time`) | Płynność przywołania, pauzy i skupienie, ECDF czasu, kwantyle język × tryb, kompromis szybkość–trafność, czas vs `R`, próba i pora dnia. |
| **Expectation vs reality** (`/stats/calibration`) | Kalibracja modelu FSRS: nadwyżka `O − E`, `z-score`, Brier, log-loss, reliability diagram, macierze nadwyżki (po `R`, `S`, `elapsed`) i skumulowany dryf w pasmie `±2σ`. |
| **Words** (`/stats/words`) | Sortowalna tabela każdego słowa (domyślnie od najgorszego `O − E`). |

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

W zakładkach `Vocabulary & dynamics`, `Response time`, `Expectation vs reality` i `Words` dostępne są przyciski `csv` i `json` (z `/v2/stats/log`, do 100 000 najnowszych odpowiedzi). Kolumny CSV:

`time, lang, word, rank, mode, source, correct, ms, median_ms, hint, R_before, committed, score, rating, elapsed_days, S_before, S_after, D_before, attempt, gap_cards, answer_len`
