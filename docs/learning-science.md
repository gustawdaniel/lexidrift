# Na czym opiera się nauka w LexiDrift

Stan na 2026-12-24. Przy każdej pracy zapisano, co z niej naprawdę przeczytano.

| Co wiadomo | Ile to daje | Co robi aplikacja | Przeczytane |
|---|---|---|---|
| Przywoływanie słowa w **zmiennych zdaniach** uczy lepiej niż w stałym. Uczący się błędnie sądzą, że jest odwrotnie. | d = 0,33–0,81 na teście zaraz po nauce; po 24 h 58% i 51% | Słowo wraca w nowym zdaniu | [Butowska-Buczyńska i in., PNAS 2024](https://doi.org/10.1073/pnas.2413511121), pełny tekst |
| **Własne zdanie o sobie** pomaga zapamiętać słowo lepiej niż podanie tłumaczenia albo zdanie z definicją. | po tygodniu 17% i 10%; 22% i 18% | Pisanie własnych tekstów; Twoje zdania wracają jako ćwiczenia | [Psychonomic Bulletin & Review 2025](https://link.springer.com/article/10.3758/s13423-025-02674-w), pełny tekst |
| **Zdania AI na temat ucznia** podnoszą motywację, a wpływ na pamięć jest skromny. Pojedyncze zdania od AI bywały trudniejsze w odbiorze. | bez liczb | Tematy w połowie nowych zdań, kontrola trudności, porównanie na własnych danych | [CHI 2024](https://dl.acm.org/doi/10.1145/3613904.3642393), tylko omówienie |
| **Ciekawe, ale zbędne szczegóły** lekko szkodzą nauce. | g = −0,16 (50 badań) | Zdania krótkie, bez ciekawostek i żargonu | [Educational Psychology Review 2025](https://link.springer.com/article/10.1007/s10648-025-10099-z), tylko streszczenie |
| Znajomość słowa ma **stopnie**: rozpoznanie wyprzedza przywołanie. | ten sam układ we wszystkich pasmach częstości | Stopnie słowa w `Active words` | [Laufer i Goldstein 2004](https://doi.org/10.1111/j.0023-8333.2004.00260.x), [González-Fernández i Schmitt 2020](https://eprints.whiterose.ac.uk/id/eprint/146027/), streszczenia |
| Słownictwo **używane z wyboru** rośnie najwolniej: przez rok nauki w szkole nie wzrosło, choć bierne tak. | 48 uczniów | Osobny stopień „we własnym tekście” | Laufer 1998, za późniejszymi pracami |
| Podanie słowa zapomina się szybciej niż znaczenie. | po czasie zostaje 25% i 39% | Częste słowa częściej pytane o samo słowo | [Webb i in. 2020](https://eric.ed.gov/?id=EJ1277328), streszczenie |
| Układanie zdań z **zupełnie nowym** słowem może przeszkadzać w nauce jego formy. | 4,4 i 9,6 z 12; wynik bywa podważany | Zadania z pisania biorą tylko słowa, które już rozumiesz | [Barcroft 2004](https://www.researchgate.net/publication/229003412_Effects_of_sentence_writing_in_second_language_lexical_acquisition), omówienie |

## Czego to nie dowodzi

* W pracy z PNAS badani podawali **znaczenie** obcego słowa, a zdania były w ich języku. U nas trzeba podać samo słowo w obcym zdaniu, więc przeniesienie wyniku jest rozsądnym założeniem, nie faktem.
* W pracy o zdaniach o sobie zdania układał uczący się. Nie wynika z niej, że tak samo działa cudze zdanie na jego temat.
* Dlatego aplikacja losuje rodzaj zdania i pokazuje w `Active words`, co działa u Ciebie.
