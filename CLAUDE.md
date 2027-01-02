# LexiDrift — notatki dla agentów i deweloperów

Monorepo: `app/` (SvelteKit SPA, app.lexidrift.com), `api/` (Fastify, `/v2/*` dla aplikacji), `lexify/` (definicje, gpt-4o),
`vocalize/` (TTS), `imagify/` (obrazy, FLUX), `video/` (Rust), `landing/` (Astro, lexidrift.com), `docs/`, `data/`.
Szczegóły usług, portów i deployu: `README.md`.

## Sekrety — gdzie są (nigdy nie wypisuj wartości, nie commituj)

| Co | Gdzie |
|---|---|
| Bugsink (odczyt błędów) | `~/.config/bugsink/lexidrift.env` — `BUGSINK_URL`, `BUGSINK_TOKEN` (na Macu autora, poza repo) |
| Cloudflare (Pages, DNS) | `~/.config/cloudflare.env` |
| Sekrety usług na produkcji | `/root/<usługa>.lexidrift.com/.env` na hoście `lexidrift` (188.245.164.95), poza gitem |
| Lokalny dev API | `api/.env` (gitignored) |
| Klucze VAPID (push) | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` w `/root/api.lexidrift.com/.env`; kopia: `~/.config/lexidrift/vapid.env` na Macu. Przy odtwarzaniu serwera wstaw te same klucze — nowe unieważnią subskrypcje push |

Wczytanie bez wypisywania: `set -a; . ~/.config/bugsink/lexidrift.env; set +a`.
Jeśli pliku nie ma — poproś użytkownika o jego utworzenie, nie zgaduj tokenu.

## Kopie danych (lokalnie, `backup/` jest w .gitignore)

- `backup/turso-lexidrift-2026-12-05.json` — cache odpowiedzi gpt-4o z lexify (z niego odbudowano definicje).
- `backup/old-3p7sz-2026-12-06/` — pełny `mongodump --gzip` starej bazy produkcyjnej (klaster `cluster0.3p7sz`, adres w `.env.mongo`),
  czasy aplikacji Vue: 17 kont, historia nauki do kwietnia 2026. `contacts.csv` obok to e-maile starych użytkowników
  (dane osobowe — nigdy do repo ani na zewnątrz bez zgody właściciela). Odtworzenie: `mongorestore --gzip --nsInclude='lexi_drift.*' …`
  do **osobnej** bazy, nie do `lexi_drift`.
- Decyzja 2026-12-06: starej historii **nie** łączymy z obecną bazą (inny model powtórek). Kopia służy archiwizacji
  i kontaktowi ze starymi użytkownikami (informacja, że kod jest open source).

## Błędy: Bugsink

Instancja tylko dla LexiDrift: https://lexidrift.bugsink.com (projekt 1, każda aplikacja ma własną instancję Bugsink).
Usługi raportują z tagiem `service` (`app`, `api`, `lexify`, `vocalize`, `imagify`, `video`); tylko wyjątki i 5xx.

```sh
set -a; . ~/.config/bugsink/lexidrift.env; set +a
# lista problemów (najnowsze), potem zdarzenia jednego problemu
curl -s -H "Authorization: Bearer $BUGSINK_TOKEN" "$BUGSINK_URL/api/canonical/0/issues/?project=1"
curl -s -H "Authorization: Bearer $BUGSINK_TOKEN" "$BUGSINK_URL/api/canonical/0/events/?issue=<issue-uuid>"
```

Przed pracą nad błędami sprawdź Bugsink — to najlepsze źródło prawdy o tym, co psuje się na produkcji.

## Deploy

Push na `main` → GitHub Actions per usługa (filtr ścieżek) → obraz do `registry.preciselab.space` → `docker compose up` na hoście.
Landing: Cloudflare Pages buduje z GitHuba (`landing/`). Po pushu sprawdzaj `gh run list` — skrypt deployu robi
`compose down` przed `up`, więc kontener, który nie wstanie, oznacza przerwę w działaniu usługi.

## PWA i przypomnienia

`app/` jest instalowalną PWA (`static/manifest.webmanifest`, `src/service-worker.ts`: cache tylko powłoki, API zawsze przez sieć).
Wieczorne przypomnienie: Web Push z API (`api/src/v2/reminders.ts`, pętla co minutę po starcie serwera), subskrypcje w
`push_subscriptions`, ustawienia w `users.reminder` (`time` HH:MM + `tz`). Wysyła raz dziennie, w oknie 2 h od wybranej
godziny, tylko gdy coś zostało na dziś. iOS: push działa tylko w zainstalowanej PWA (Dodaj do ekranu głównego).

## Cele pamiętania i kalibracja FSRS

`api/src/v2/targets.ts`: FSRS liczy stabilność i trudność, a kalibracja (regresja logistyczna per pamięć i język, `srs_calibration`, odświeżana
raz na dobę) przelicza jego prognozę na prawdziwą szansę dobrej odpowiedzi. Cele z ustawień (`users.targetByLang`) zmieniają **tylko termin** karty
(`due`, `scheduled_days`), nigdy pamięci; zapis ustawień przelicza terminy od razu. Brak celu = terminy zwykłego FSRS.
Cel czynny przesuwa tylko słowa, o których użycie padnie wtedy pytanie (`planDays`); przy słabym znaczeniu zostaje termin FSRS, zapamiętany w `srs_cards.fsrsDue`.
Każda odpowiedź zapisuje obie prognozy sprzed odpowiedzi (`forecast`, `calibrated`), a `GET /v2/targets` podaje ich porównanie (`check`).
Nie schodzimy poniżej najniższej szansy, dla której są dane (`low`): krzywa jest płaska i dawałaby przerwy na lata.

## Rozumienie i używanie (`knowledge.ts`)

Cel nauki: Σ częstość × szansa, że słowo znasz, osobno dla rozumienia i używania, z wagą z suwaka (`users.balanceByLang`, per język). Z tego zysku
(`gainOf`) wynika wybór pytania (`question` w `dual.ts`; bez stałego progu), kolejność powtórek i nowe słowa (`chooseWords`). Znajomość języka licz
zawsze przez `coverage` + model z `/words/map` (`vocab.ts`), nigdy z samych `srs_cards`: one obejmują tylko słowa zaczęte w aplikacji.
Krzywa używania = krzywa rozumienia przesunięta o lukę ≥ 0. Uczą ją tylko quick checks użycia (`srs_reviews.probeSkill: 'active'`); nie zmieniają one krzywej rozumienia.
Krzywa słownictwa uczy się tylko z szybkich sprawdzeń i mówi o słowach spoza nauki; słowa z nauki liczy ich własna pamięć. Nie dodawaj do krzywej powtórek:
mierzą naukę w apce, nie wcześniejszą wiedzę. Sesja (dual) dokłada sprawdzenia ponad limit nowych słów (`dailyCheck`, po jednym, do 5 dziennie na język):
słowo i umiejętność, które najbardziej zmniejszą niewiedzę modelu (`informativeChecks`), a po pierwszym tylko, gdy pytanie dużo wniesie. `GET /v2/stats/known` (`knownWords`) podaje, ile i których słów uczeń rozumie i umie użyć; to źródło mapy słów.
Procent przy piosence to średnia tych samych szans rozumienia po różnych słowach tekstu (`userSongState`); sama karta w nauce nie liczy się jako znana.
Wybory w lekcjach mylonych par (`contrast_answers`) to tylko historia: nie zmieniają FSRS ani kolejności powtórek.

## Plan dnia (`studyPlan.ts`)

`users.studyPlan` = minuty dziennie, `listen` = udział słuchania (reszta to słówka), `write` > 0 = jeden własny tekst dziennie, liczony w tekstach z `writings`,
bez minut i bez zaległości (brak planu = bez planu). `GET /v2/plan` podaje resztę na dziś i język; brakujące słuchanie z ostatnich 6 dni rozkłada się na kolejne
(najwyżej dwukrotność dnia), dni sprzed `since` nie są zaległością. Język wynika z `coverage` i suwaka, nie z ustawień.
Limit powtórek = czas na słówka / własne tempo z 4 tygodni (`reviewLimit`), nigdy powyżej `maxReviewsPerDay`; używaj go wszędzie zamiast samego ustawienia.
Czas pisania i słuchania mierzy aplikacja (`trackTime`) i wysyła do `study_time` jako rosnący licznik (`$max`), więc ponowienie nic nie dubluje.
Piosenki wliczają się do słuchania, a jeden odcinek skończony z pytaniami zamyka słuchanie na cały dzień, niezależnie od minut.

## Notatki i pomyłki na karcie słowa

Notatka użytkownika: `word_notes` (`userId` + `definitionId`, do 500 znaków, zwykły tekst), API w `api/src/v2/notes.ts`, przychodzi
razem z sesją. Przed odpowiedzią widać ją tylko po kliknięciu podpowiedzi (kosztuje tyle co dwie). W aplikacji każda zmiana idzie najpierw do
localStorage (`app/src/lib/state/notes.svelte.ts`), potem do API z wersją `rev`/`base`; 409 = nowsza wersja z innego urządzenia, wybiera użytkownik.
Wcześniejsze złe odpowiedzi czytamy z `srs_reviews` dopiero po ocenie.
Wszystko, co czeka na wysłanie (odpowiedzi w `outbox.svelte.ts`, notatki), ma właściciela: przed każdym żądaniem sprawdzamy `session.userId`,
bo `api()` dokłada token konta zalogowanego w tej chwili, a nie tego, które daną zapisało.

## Odcinki do słuchania (`/listen/episodes`)

`api/src/v2/episodes.ts` + `articles.ts`: świeży artykuł → opowieść w języku nauki na poziomie z modelu słownictwa (`STORY_MODEL`) →
głos (`TTS_MODEL`) → czas każdego słowa z `whisper-1` dopasowany do tekstu (`alignWords`) → 4 pytania, ocena tylko rozumienia, wynik per język.
Początkujący (model daje <50% już przy randze 300): zamiast artykułu historyjka ze słów z `srs_cards` + 6 nowych (`writeEasyStory`), pokrycie
sprawdza kod (`storyFit`), nowe słowa trafiają do `user_queue`, pytania są w języku ojczystym.
Kolekcja `episodes`, MP3 na S3 w `episodes/`. Oczekiwane odpowiedzi wychodzą z API dopiero po odpowiedzi; liczy się pierwsza próba.
Ten sam artykuł nie wraca w innym języku (pytania sprawdzałyby pamięć). Codzienny odcinek dostaje tylko ktoś, kto skończył jakiś w ostatnich 7 dniach
i nie ma nieposłuchanego z ostatnich 3 dni. Adresy artykułów są cudze: pobieraj je wyłącznie przez `fetchPublic` (blokuje sieć serwera).
Zainteresowań (`interests`) celowo tu nie używamy: służą do żartobliwych zdań i psuły wybór tematów.

## Pułapki

- `lexify`, `vocalize` i `imagify` wymagają JWT użytkownika albo `X-Service-Token` (moduł `src/adapters/io/guard.ts`, ten sam w trzech usługach) i mają limity per użytkownik/IP (`*_LIMIT_USER`, `*_LIMIT_IP`). Bez `JWT_SECRET` w `.env` usługa nie wystartuje.

- **Wersje pnpm muszą się zgadzać z Dockerfile**: backendy instalują `pnpm@9.15.4`, `app` — `pnpm@11.13.0`
  (lokalnie `npx -y pnpm@<wersja> …`). Lockfile z innej wersji (np. inny format hasha `patchedDependencies`)
  wywala `pnpm install --frozen-lockfile` w CI.
- `video` (Rust) potrzebuje `ca-certificates` w obrazie (sentry → reqwest + rustls).
- Baza: Atlas `cluster0.a938x`, baza **`lexi_drift`**. Baza `lang` na tym klastrze to stary projekt xue — nie lexidrift.
- Listy frekwencyjne (`words`): OpenSubtitles 2018 (hermitdave/FrequencyWords, 50k/język, CC BY-SA 4.0 — wymaga atrybucji),
  import `api/scripts/import-frequency-lists.ts`. Niemiecki: pisownia odtworzona (rzeczowniki wielką literą), sie/Sie osobno.
  Rangi w `definitions` i `srs_cards` muszą się zgadzać z `words` — skrypt je przelicza.
  Rangę pojedynczego słowa spoza 50k daje `fullRanks` (`fullList.ts`, kolekcja `frequency_lists`, import `api/scripts/import-full-lists.ts`).
  Nie dopisuj takich słów do `words`: to skala mapy i modelu. Zwroty z kilku słów celowo nie mają rangi.
- Wszystkie odwołania w bazie to ObjectId (także `srs_cards.definitionId` od 2026-12-12) — nie zapisuj ID jako stringów.
- Skrypty naprawcze danych (`api/scripts/`) zawsze robią kopię do `backup/` przed zmianą.
- FSRS (ts-fsrs) liczy dni w dół do pełnych dób — R liczymy sami z ułamkowych dni (`api/src/v2/srs.ts`).
- Wszystkie wyniki AI są cache'owane w `ai_exercises`; nie generuj ćwiczeń bez sprawdzenia cache.

## Konwencje

- Komentarze w kodzie po polsku, UI po angielsku.
- Bez linii atrybucji w commitach i PR-ach.
- Typecheck przed commitem: `npx svelte-check` (app), `npx tsc --noEmit -p .` (backendy).
- Testy API: `cd api && pnpm test` — jednostkowe + e2e na prawdziwym MongoDB w pamięci (`mongodb-memory-server`,
  pierwsze uruchomienie pobiera binarkę mongod). Uruchamiane też w CI przed każdym deployem API (`needs: test`).
- API v1 dawnej aplikacji Vue usunięte 2026-12-06; zostały `/`, `/google-verify`, trasy usługi video i `/v2/*`. Bez Prismy — tylko sterownik `mongodb`.
