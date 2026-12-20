# Tour-Guide

Web-App (PWA), die unterwegs durch einen Ausflug oder Stadtrundgang führt: Karte mit eigenem Standort, Stationskarten mit Details, nach jeder Station „Wie geht’s weiter?“ mit Alternativen, Zeitplan mit Fixpunkten (Warnung, wenn es knapp wird), Hinlaufen über Google Maps oder Apple Karten, WhatsApp-Nachricht mit Treffpunkt.

- Statische Seite für GitHub Pages, keine Datenbank. Fortschritt und hochgeladene Touren liegen im Browser (localStorage).
- Karte: Leaflet 1.9.4 (`vendor/leaflet/`, BSD-2) mit OpenStreetMap-Kacheln. Einmal angesehene Kacheln und Bilder bleiben im Cache (`sw.js`), für Funklöcher.
- Neue Tour = neue JSON-Datei. In der App unter „Touren“ hochladen oder einfügen, oder fest ins Repo legen: Datei nach `tours/`, Eintrag in `tours/index.json`.
- Aufruf einer bestimmten Tour: `?tour=<id>`.

## Tour-Datei

Beispiel: `tours/regensburg-2026-12-20.json`. Pflicht: `tour.titel`, `tour.datum` (JJJJ-MM-TT), `tour.start` (`name`, `lat`, `lon`, `zeit`), `stationen[]` mit `id`, `name`, `lat`, `lon`.

| Feld | Bedeutung |
|---|---|
| `tour.tempo_m_pro_min` | Gehtempo für Schätzungen (Standard 60, mit kleinen Kindern ~55) |
| `tour.kontakt` | `name`, `telefon` (optional, mit Ländervorwahl), `text` für die WhatsApp-Nachricht |
| `tour.entwurf` | Hinweistext oben, solange die Tour nicht geprüft ist |
| `fixpunkte[]` | `zeit`, `station`, `text`: feste Termine, die App warnt bei Verspätung |
| `stationen[].dauer_min` | geplanter Aufenthalt |
| `stationen[].weiter[]` | Alternativen nach der Station: `ziel` (Station-id oder `start`), `etikett`, `gehzeit_min` |
| `stationen[].nur_alternative` | `true` = nicht im Hauptplan, nur als Alternative |
| `stationen[].bild` | `url`, `urheber`, `lizenz`, `seite` (bevorzugt Wikimedia Commons) |
| `stationen[].icon` | Emoji als Platzhalter, wenn kein Bild da ist |
| sonst | `adresse`, `oeffnung`, `text`, `kindertipp`, `quellen[]` (`titel`, `url`) |

Reihenfolge der Stationen in der Datei = geplante Route. Wählt man eine Alternative, die weiter hinten im Plan liegt, werden die Stationen dazwischen übersprungen (Fixpunkte bleiben) und lassen sich im Plan wieder aufnehmen.
