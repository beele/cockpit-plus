<img src="apps/id7_cockpit_plus/icon.png" width="76" align="right" alt="Cockpit+">

# Cockpit+ dla BMW iDrive 7 (`id7_cockpit_plus`)

**Rozszerzenie cyfrowego zestawu wskaźników KOMBI4 i wyświetlacza HUD w BMW iDrive 7 (MGU).**

Cockpit+ to otwarte oprogramowanie do nawigacji FullView i dodatkowych wskazań kokpitu. Aplikacja odczytuje telemetrię UDS wyłącznie do odczytu. Interfejs aplikacji jest po polsku, a teksty wyświetlane na zestawie wskaźników i HUD są domyślnie po polsku; można je przełączyć na angielski.

> [!NOTE]
> Wersja `0.10.2` poprawia zużycie energii w hybrydach, dodaje wyraźny dystans przejechany na EV oraz wprowadza osobną opcję wyświetlania biegów `D1-D8` dla zegarów M Style. Wcześniejsza wersja `0.10.1` wprowadza nowe graficzne menu iDrive **STUDIO** z wpieczoną polską czcionką GPU (`ąćęłńóśźż`), osobne profile ustawień na kluczyk kierowcy BMW (`SessionManager`), nagrywanie diagnostyki i skoków pamięci z eksportem na telefon przez **kod QR** (`cockpit-fullview` `1.2.0` + `cockpit-logs.socket`), kompaktowy profil HUD, auto-pauzę w trybie Sport, opcję zachowania mapy na zegarach podczas połączeń, konfigurowalne progi ostrzeżeń temperatur, wielokierunkowe strzałki pasów oraz poprawki pamięci, multimediów i alertów 12 V (z pełnym zachowaniem **Ostrzeżeń Yanosik**, **kart Waze OCR** i **Comfort Wings Map**). Wcześniejsza wersja `0.9.35` dodała wybór trybu wyświetlania **HUD** (`Wszystko`, `Tylko ostrzeżenia Yanosik`, `Tylko wskazówki dojazdu`, `Tylko mapa`, `Wył.`) sterujący również mapą na HUD w „Mapy na zegarach”, odczyt limitu prędkości i aktywny format odległości dla odcinkowego pomiaru prędkości Yanosik, nową ikonę oraz tytuł **Cockpit+ PL**, wolniejsze i płynniejsze przewijanie długich tytułów multimediów, natychmiastowe przełączanie widżetu przyciskiem **BC** oraz poprawkę wyświetlania biegu `D1-D8` na dolnym pasku (`next_to_d`, bez blokowania przez sygnał MDrive lub stare ustawienia `clusterProfile`). Wersja `0.9.34` aktualizuje komponenty bazowe do najnowszych wydań Roberta (`cluster-render` `2.10.0` / upstream `0.10.0`, `waze-on-cluster` `2.18.5` / upstream `0.18.5`, `robertn_waze_cluster` `0.10.2` / upstream `0.10.1` oraz `mgu-render` `0.8.2`) z pełnym zachowaniem łatek Cockpit+ FullView `1632x720`, masek i ekstraktora Waze/Yanosik, włącza domyślnie automatyczny tryb dzień/noc mapy CarPlay na zegarach (`carplay-view.json` → `colours: "auto"`) przez `cockpit-fullview`, ulepsza **Ostrzeżenia Yanosik** o ciągłe odliczanie dystansu na podstawie prędkościomierza co `100 m` (oraz do `50 m` przy końcówkach typu `650 m`) aż do pełnego przejechania dystansu (niezależnie od zniknięcia lub statycznej wartości powiadomienia CarPlay), blokuje rozmiar biegu `D1-D8` na dolnym pasku na `100%` oraz naprawia błąd kolejności czystej instalacji pomiędzy `cockpit-fullview` i `waze-on-cluster` (`features.conf`: `hosted_vpp_scale = 1` i `always_packed = 1` dla 27–30 FPS + ostrzeżenie o braku `features.conf` w menu głównym). Wcześniejsza wersja `0.9.33` dodała funkcję **Ostrzeżenia Yanosik (dla iPhone)** (odczyt dolnego popupu Yanosik z ekranu CarPlay przez `waze-on-cluster` i wyświetlanie paska ostrzeżenia pod Kartą Manewru na KOMBI4 wraz z podtrzymaniem w tle, regulacją w Studiu Położenia i diagnostyką; ze względu na obciążenie procesora funkcja jest domyślnie włączona i nie może działać równocześnie z „Karty manewru i ETA dla Waze”, które są domyślnie wyłączone), a także obsługę standardowych zegarów 260 km/h w trybie Comfort Wings. Ograniczenie: wykrywanie CarPlay obsługuje wyłącznie układ z kierownicą po lewej stronie (LHD; samochody RHD z dokiem CarPlay po prawej nie są wspierane). Polski pozostaje domyślnym językiem interfejsu, a funkcje obrazu CarPlay, mapy, wskaźników oraz HUD są przeznaczone dla BMW iDrive 7 z MGU i KOMBI4. Przed instalacją lub konfiguracją wykonaj kopię ustawień samochodu. Nie odinstalowuj `mgu-store` ani `mgu-deploy`.

## Przykładowa konfiguracja widoku FullView:
<img width="5712" height="4284" alt="IMG_7894" src="https://github.com/user-attachments/assets/b85c74fd-3cc0-4909-a867-1db9bda99470" />

## Przykładowa konfiguracja widoku Comfort Wings:
<img width="5451" height="3869" alt="IMG_8170" src="https://github.com/user-attachments/assets/9520de14-b1c6-406f-be47-954412b2070c" />

## Funkcje

- **Cztery tryby mapy zestawu wskaźników:** FullView z płynnym wygaszaniem krawędzi, Center Small Map, Comfort Wings Map z krzywoliniową maską dopasowaną do wewnętrznych rantów paneli oraz tryb fabryczny z mapą i kartą BC BMW.
- **Cyfrowy prędkościomierz GPU:** wybór kroju sportowego lub fabrycznego, cztery rozmiary oraz korekta wskazania względem prędkościomierza BMW.
- **Prawy widżet BC:** multimedia z wieloma źródłami (CarPlay, Android Auto, Bluetooth, USB, Radio FM/DAB) z okładką albumu/stacji i tekstem, dane podróży (konfigurowalny rozmiar przebiegu całkowitego i dynamiczny tryb podróży) i napędu, ciśnienie oraz temperatura opon, alerty i prognoza końca ładowania hybrydy plug-in.
- **Karta manewru i ETA:** regulacja rozmiaru, tła, wyrównania, odległości wyświetlenia i położenia.
- **Ostrzeżenia Yanosik (dla iPhone):** domyślnie aktywny odczyt alertów Yanosik z CarPlay (fotoradar, pomiar odcinkowy, kontrola, inspekcja, zatrzymany pojazd i inne) z paskiem ostrzeżenia pod Kartą Manewru i podtrzymaniem odległości po otwarciu menu BMW. Funkcja wyklucza się wzajemnie z „Karty manewru i ETA dla Waze” i wymaga aut z kierownicą po lewej stronie (LHD).
- **Studio położenia elementów:** niezależne przesuwanie wskazań zestawu wskaźników i HUD.
- **HUD:** nawigacja, dane samochodu i odstęp od poprzedzającego pojazdu. Tryb nawigacji może ustąpić fabrycznej mapie skrzyżowania.
- **Automatyczne dopasowanie do pojazdu:** obsługa BEV, PHEV i aut spalinowych, danych temperatury, biegu, akumulatorów oraz hamowania i rekuperacji.

## Zawartość źródła MGU Store

Repozytorium buduje paczki z aktualnych źródeł Roberta Nisipeanu z [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps), ale zachowuje własną numerację wersji dystrybuowanych przez Cockpit+, tak aby MGU Store rozpoznawał je jako aktualizacje istniejących instalacji.

| Komponent | Rodzaj | Wersja | Zastosowanie |
| --- | --- | --- | --- |
| `cluster-render` | Narzędzie | `2.10.0` (upstream `0.10.0`) | Renderowanie warstw zestawu wskaźników i HUD, tekst GPU oraz wygaszanie krawędzi mapy |
| `waze-on-cluster` | Narzędzie | `2.18.5` (upstream `0.18.5`) | FullView `1632x720`, auto dzień/noc CarPlay, ekstraktor Waze i Yanosik oraz projekcja na zegary i HUD |
| `robertn_waze_cluster` | Aplikacja | `0.10.2` (upstream `0.10.1`) | Panel sterowania i diagnostyki „Maps on cluster” |
| `cockpit-fullview` | Narzędzie | `1.2.0` | Konfiguracja trybu FullView, synchronizacja czcionek, auto dzień/noc CarPlay oraz eksport logów QR (`cockpit-logs`) |
| `id7_cockpit_plus` | Aplikacja | `0.10.2` | Menu graficzne STUDIO, widżety zestawu wskaźników, Yanosik/Waze i HUD |

## Instalacja z MGU Store

1. Połącz samochód z Wi-Fi lub hotspotem i otwórz **MGU Store → Sources (Źródła)**.
2. Dodaj źródło typu **Releases**:

   ```text
   bmw-apps/cockpit-plus-pl
   ```

3. Zainstaluj **Cockpit+**. MGU Store powinien automatycznie rozwiązać zależności `cluster-render`, `waze-on-cluster`, `robertn_waze_cluster` („Maps on cluster” / „Mapy na zegarach”) i `cockpit-fullview`.
4. Uruchom ponownie iDrive, przytrzymując pokrętło głośności przez około 30 sekund.

Jeśli wcześniej używałeś innego źródła zawierającego `cluster-render`, `waze-on-cluster` lub `robertn_waze_cluster`, pozostaw aktywne tylko jedno źródło dostarczające te komponenty na czas aktualizacji. Nie usuwaj `mgu-store` ani `mgu-deploy`.

## Język kokpitu

Menu Cockpit+ jest po polsku. W menu **Ogólne → Język tekstów kokpitu** wybierz:

- **Angielski** — ustawienie domyślne;
- **Polski** — polskie etykiety i komunikaty na zestawie wskaźników oraz HUD.

Zmiana dotyczy tekstów graficznych wyświetlanych w kokpicie. Jednostki i progi temperatury konfiguruje się osobno w ustawieniach.

## Budowanie i weryfikacja

Wymagany jest Python 3 oraz Node.js. Do lokalnego pakietu testowego użyj stub-SDK:

```sh
python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --language en --stub-sdk id7_cockpit_plus
```

Uruchom testy repozytorium i narzędzia FullView:

```sh
REQUIRE_DIST=1 node test/run_tests.js
node test/fullview_companion_test.js
```

Podgląd pulpitu uruchom poleceniem:

```sh
npm run bench
```

## Licencje i podziękowania

- `id7_cockpit_plus`, `waze-on-cluster` i `robertn_waze_cluster`: GPL-3.0-only / GPL-3.0-or-later.
- Klient i protokół `cluster-render`: MPL-2.0; usługa: GPL-3.0-or-later.
- `mgu-render`: GPL-3.0 / MIT.
- Projekt korzysta z pracy [`chyiz/idrive7-cluster-plus`](https://github.com/chyiz/idrive7-cluster-plus), [`cauliflowermossgrape/idrive7-apps`](https://github.com/cauliflowermossgrape/idrive7-apps), [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) i [`robertnisipeanu/mgu-store`](https://github.com/robertnisipeanu/mgu-store).
