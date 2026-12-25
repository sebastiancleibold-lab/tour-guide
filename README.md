# Tour-Guide

Web-App (PWA), die unterwegs durch einen Ausflug oder Stadtrundgang führt: Karte mit eigenem Standort, Stationskarten mit Details, nach jeder Station „Wie geht’s weiter?“ mit Alternativen, Zeitplan mit Fixpunkten (Warnung, wenn es knapp wird), Hinlaufen über Google Maps oder Apple Karten, WhatsApp-Nachricht mit Treffpunkt.

- Statische Seite für GitHub Pages, keine Datenbank. Fortschritt und hochgeladene Touren liegen im Browser (localStorage).
- Karte: Leaflet 1.9.4 (`vendor/leaflet/`, BSD-2) mit OpenStreetMap-Kacheln. Einmal angesehene Kacheln und Bilder bleiben im Cache (`sw.js`), für Funklöcher.
- Neue Tour = neue JSON-Datei. In der App unter „Touren“ hochladen oder einfügen, oder fest ins Repo legen: Datei nach `tours/`, Eintrag in `tours/index.json`.
- Aufruf einer bestimmten Tour: `?tour=<id>`.

## Tour-Datei

Die App liest zwei Formate:

1. **`tour-guide/1.0`** (so erzeugt Claude die Touren): `tour`, `orte[]` als Pool mit `typ`, `tags`, `oeffnung` je Wochentag (`{"so": "10:00-20:00"}`), `bild`, `plan[]` (`ort`, `an`, optional `fix`, `fix_text`), `alternativen{ort-id: [{ziel, etikett, grund}]}` und `filter[]` (`label`, `bevorzugt`, `meidet` als Tags). Die App wandelt es beim Laden um. Erster Plan-Eintrag = Start; taucht der Start am Ende wieder auf, gibt es „Zurück zum Auto“. Filter erscheinen als Knöpfe („Mir ist kalt“ …) und schlagen offene, passende Orte in der Nähe vor. Öffnungszeiten werden gegen die geplante Ankunft geprüft.
2. Das einfache App-Format unten.

### Einfaches App-Format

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

## Bedienung (ab Version 8)

- Runder Knopf unten rechts wechselt zwischen Route und Karte (zeigt immer das Symbol der anderen Ansicht).
- Station nach links wischen und rot „Löschen“ tippen: Sie fliegt aus der Route und steht danach unter „Weitere Orte“ (dort wieder einplanbar).
- Zahnrad oben rechts: Touren laden und teilen, dunkle Ansicht, zurücksetzen.
- Treffen mit anderen (Fixpunkte mit „Treffen“ im Text) zeigt die App nur, wenn in der Tour `"treffen_anzeigen": true` steht.
- Station antippen: Detailseite mit Foto, Hinlaufen, WhatsApp und Alternativen zum Tauschen.
- Station gedrückt halten und schieben: Reihenfolge ändern.
- Fußwege kommen vom OSM-Fußgänger-Routing (routing.openstreetmap.de, FOSSGIS) und werden auf dem Gerät gespeichert. Ohne Netz zeigt die Karte gestrichelte Luftlinien.
