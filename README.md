# Tellr ✉️

**Selbst gehosteter, modularer Web-Client für E-Mail, Kalender, Kontakte, Aufgaben und Dateien** –
für Microsoft 365, Google Workspace/Gmail, IMAP/SMTP, CalDAV/CardDAV und Nextcloud.
Mit gemeinsamem Posteingang, überlagerten Kalendern, S/MIME, Teams/Meet-Meetings,
lokalem KI-Assistenten (Ollama), Push-Benachrichtigungen, Mehrbenutzer- und Admin-Bereich,
Zwei-Faktor-Anmeldung, REST-API mit Webhooks, Team-Chat mit Audio-/Videoanrufen sowie mailcow-, Mail-Archiver-, Paperless-ngx-, BookStack-, Zammad- und 3CX-Anbindung.
Läuft als ein Docker-Container.

---

## Funktionen

| Bereich | Umfang |
|---|---|
| **Microsoft 365** (Graph API) | Mail inkl. **freigegebener Postfächer** (lesen & senden als), Kalender, Kontakte + Firmenverzeichnis, Aufgaben (To Do), OneDrive, Teams-Besprechungen, Abwesenheitsnotiz |
| **Google** | Gmail (Labels als Ordner), Kalender + Google Meet, Kontakte (People API, Verzeichnis), Google Tasks, Google Drive, Abwesenheitsnotiz |
| **IMAP / SMTP** | Beliebige Anbieter, IMAP IDLE (Push), Sent-Ablage, Aliasse, Autokonfiguration (Thunderbird-ISPDB) |
| **CalDAV / CardDAV** | Kalender (inkl. Serienterminen), Aufgaben (VTODO), Adressbücher – z. B. Radicale, Baïkal, SOGo, mailbox.org |
| **Nextcloud / WebDAV** | Kalender, Kontakte, Aufgaben und Dateien inkl. Freigabelinks |
| **Ordner** | Anlegen, umbenennen, löschen und per **Drag & Drop verschieben**: auf einen anderen Ordner oder, für die oberste Ebene, auf die Kontozeile (bei mehreren Postfächern auf die Zeile des Postfachs) ziehen; Unterordner, Favoriten und Mailregeln ziehen beim Verschieben und Umbenennen mit |
| **Mails verschieben & kopieren** | Per Drag & Drop auf einen Ordner: im selben Postfach verschieben, mit **Strg** (Mac: Alt) kopieren; in ein **anderes Postfach oder Konto** wird immer kopiert. Ohne Maus über *Kopieren nach …* (Rechtsklick, Auswahl- und Leseleiste) mit Kontoauswahl. Signierte und verschlüsselte Mails lassen sich nicht in ein anderes Microsoft-365-Postfach kopieren (die Signatur ginge verloren) |
| **Mehrere Konten** | Gemeinsamer Posteingang (kontoübergreifend sortiert), Suche im Ordner, im ganzen Konto (alle Unterordner) oder kontoübergreifend, Farben pro Konto |
| **Konversationsansicht** | Nachrichten nach Unterhaltung gruppiert (Thread-ID von Microsoft/Gmail, bei IMAP über Message-ID/In-Reply-To und Betreff), Leseansicht mit allen Nachrichten des Threads – *Einstellungen → Allgemein*; Doppelklick öffnet eine Nachricht oder Unterhaltung (auch eine einzelne Nachricht einer aufgeklappten Unterhaltung) in einem **eigenen Fenster** |
| **Aufgaben** | Microsoft To Do, Google Tasks, CalDAV (VTODO) und **Tellr-eigene Aufgabenlisten** (in der Tellr-Datenbank, auch ohne passendes Konto; Listen anlegen, umbenennen, löschen) in einer Ansicht, „Fällig & überfällig“ über alle Listen; aus jeder Mail per Klick eine **Aufgabe** (mit Verweis zurück auf die Mail) oder einen **Termin** anlegen – auf Wunsch als Besprechung mit Absender oder allen Beteiligten; **Aufgaben-Vorlagen** (Rückruf, Antworten, Nachfassen, Erledigen) an Mails (auch im Rechtsklick-Menü) und Chat-Nachrichten, gesammelt in eigenen Listen „E-Mail“ und „Chat“, mit Hinweis an Mail bzw. Nachricht und direkt abhakbar |
| **Notizen** | Formatierte Notizen direkt in Tellr (Editor mit Bildern, Listen, Tabellen), automatisches Speichern, anheften, farbig markieren, Volltextsuche; als eigener Bereich und als Panel in der Seitenleiste rechts (neben einer Mail mitschreiben); Mails, Chatnachrichten, Chat-Abschnitte und Threads per Klick **als Notiz speichern** (nur der Inhalt, ohne Zitatverlauf und Signatur, mit Verweis zurück); Treffer in der zentralen Suche |
| **Kalender** | Überlagert *oder* nebeneinander (getrennte Spalten), Drag & Drop, **Mehrfachauswahl** (Strg+Klick) zum gemeinsamen Löschen, Serien, Teilnehmer, Zu-/Absagen, Online-Meeting per Klick, auf Wunsch nur die eigene **Arbeitszeit** ± Puffer sichtbar (Termine außerhalb erweitern den Bereich); zusätzlich als **Kalender-Leiste** rechts (Agenda der nächsten 7 Tage), anpinnbar neben Mail & Co. |
| **Editor** | TipTap-WYSIWYG: Schriftarten, Farben, Tabellen, Bilder (inline/cid), Links, Vorlagen, Nur-Text-Modus |
| **Signaturen** | **HTML** (im Editor bearbeitbar) und **RAW** (Quelltext wird byte-genau angehängt) – pro Konto/Absender, Standard für Neu/Antwort |
| **S/MIME** | Signieren, Verschlüsseln, Prüfen, Entschlüsseln; .p12/.pfx-Import; Empfängerzertifikate werden automatisch gesammelt |
| **OpenPGP** | PGP/MIME signieren und verschlüsseln (kompatibel mit Thunderbird, GpgOL, Proton), PGP/MIME- und Inline-PGP-Mails entschlüsseln und prüfen; eigene Schlüssel erzeugen oder importieren, Empfängerschlüssel automatisch per **Web Key Directory** finden, aus Anhängen übernehmen oder bei keys.openpgp.org suchen – siehe [OpenPGP](#openpgp) |
| **KI (Ollama)** | Umschreiben, formeller/freundlicher, kürzen/erweitern, Rechtschreibung, Übersetzen, Betreff vorschlagen, Zusammenfassen, Antwort vorschlagen, freie Anweisung – alles lokal; Zusammenfassen, Antwort und Aufgaben auch für ganze Unterhaltungen; **KI-Chat** für freie Fragen – global (auf Wunsch mit Postfach-Suche und Quellen), zu einer Mail oder zu einem ganzen Verlauf; statt Ollama auch jede OpenAI-kompatible API, welche Modelle wählbar sind, legt die Administration fest |
| **Frag Tellr** | Der KI-Chat durchsucht auf Wunsch neben Postfach und Wiki auch Notizen, Team-Chat, Aufgaben aller Quellen und den Kalender – Quellen im Chat wählbar, jede Aussage mit klickbarem Treffer (Hook `knowledgeSources`); **Antwortvorschläge mit Wissen** aus früheren eigenen Antworten und Wissensquellen; **Wochenrückblick** „Was war diese Woche?“ mit wählbarem Zeitraum, Quellen und Postfächern (Hook `reviewSources`) |
| **KI-Triage** | Neue Mails automatisch nach **Priorität** (hoch/normal/niedrig) und **Kategorie** einordnen: Etikett in der Liste, Filter „Wichtig“, nach Priorität sortieren/filtern, Begründung in der Leseansicht, Korrektur per Klick, als erledigt markieren, eigene Kategorien und Regeln, Webhook `mail.triage` – *Einstellungen → KI-Triage* |
| **Cloud-Anhänge** | Aus OneDrive / Google Drive / Nextcloud anhängen oder als Freigabelink einfügen; Mail-Anhänge in der Cloud speichern |
| **Office-Editor** | Word-, Excel-, PowerPoint- und OpenDocument-Dateien aus OneDrive, Google Drive und Nextcloud direkt in Tellr bearbeiten – **gemeinsam in Echtzeit** mit Kolleginnen und Kollegen (Collabora Online, optional) – siehe [Office-Editor](#office-editor) |
| **Benachrichtigungen** | Echtzeit (SSE), Desktop-Benachrichtigungen, Web Push (auch bei geschlossenem Tab), Terminerinnerungen |
| **Mehrbenutzer & Admin** | Anmeldung per **SSO (OpenID Connect)**, z. B. Authentik oder Keycloak, Benutzerverwaltung (anlegen, sperren, Passwort-Reset mit Änderungspflicht, 2FA zurücksetzen, überall abmelden), **Rollen** mit Modul-Berechtigungen (Anbindung einrichten bzw. verwalten) neben den Super-Admins, Richtlinien (2FA-Pflicht, Registrierung, Sitzungsdauer, erlaubte Kontotypen, max. Konten, Links in der Desktop-App), **KI-Modelle** global und je Benutzer freigeben, weitere **KI-Server** zuweisen (je Postfach wählbar), Module ein-/ausschalten, Audit-Log, System-Übersicht |
| **Profil & Sicherheit** | Profilbild und Stammdaten, **Arbeitszeiten** (für Terminsuche, Buchungsseiten und Kalenderansicht), Passwort, **2FA per TOTP** (Authenticator-App) mit Wiederherstellungscodes, aktive Sitzungen/Geräte verwalten, Datenexport, **Sichern & Übertragen** (eigene Konfiguration als Datei exportieren und in derselben oder einer anderen Instanz wieder einspielen, Zugangsdaten nur mit Passphrase und dann verschlüsselt; Admins sichern so auch System und alle Benutzer) |
| **API** | REST-API für alle Funktionen, persönliche **API-Tokens** mit Scopes (read/write/admin), interaktive Doku (OpenAPI/Swagger) unter `/api/docs`, **Webhooks** mit HMAC-Signatur (z. B. für n8n, Node-RED) |
| **mailcow** | Admin: Postfächer, Domains, Aliasse, Quarantäne, Provisionierung (Postfach + Tellr-Konto in einem Schritt). Benutzer: Kontingent, Wegwerf-Adressen, App-Passwörter, Quarantäne, Passwort ändern. Kontotyp „mailcow“ richtet IMAP/SMTP + SOGo-Kalender/Kontakte automatisch ein; mehrere Instanzen, je Instanz allen, einzelnen Benutzern oder Gruppen zugewiesen |
| **Team-Chat** | Direktnachrichten und Gruppen zwischen Tellr-Benutzern in Echtzeit (SSE): WYSIWYG-Eingabe mit Markdown-Kürzeln, @-Erwähnungen (Personen, @all), Dateien & Bilder, Antworten, Reaktionen, Bearbeiten/Löschen, Lesebestätigungen, „schreibt …“, Online-Status, Suche, Stummschalten/Anheften, Web Push, **E-Mail bei ungelesenen Nachrichten** (offline, nach einstellbarer Wartezeit, über das eigene Postfach), Webhook `chat.message`, **Threads**, **Umfragen und Terminabstimmungen**, **Sprachnachrichten** (mit Wellenform, 1×/1,5×/2×), **Statusnachricht mit Ablauf** (optional automatisch „Im Termin bis …“ bzw. „Im Gespräch“), **als ungelesen** oder **wichtig** markieren (Unterhaltung oder einzelne Nachricht, Filter „Wichtig“), Suche eingrenzbar auf eine Unterhaltung oder eine Person; zusätzlich **Mattermost, Nextcloud Talk und Microsoft Teams** in derselben Oberfläche |
| **Anrufe** | Audio- und Videoanrufe im Team-Chat (direkt und in Gruppen) über einen selbst gehosteten LiveKit-Server: **Bildschirmfreigabe** mit **Fernsteuerung** (Tellr Desktop), gemeinsames **Whiteboard** (Excalidraw, als Bild in den Chat stellbar), Klingeln mit Annehmen/Ablehnen, Web Push, verpasste Anrufe mit „Zurückrufen“, Anruf-Karte mit Dauer im Verlauf, verkleinerbares Anruf-Fenster, Hintergrund weichzeichnen oder ersetzen, Gesichter in den Kacheln automatisch mittig, **Hand heben**, Ansichten (Auto, Galerie, Sprecher, Fokus, eigenes Bild aus), Zoom in Freigaben, Chat der Unterhaltung neben dem Video, für alle beenden; weitere Personen dazuholen, **Gäste ohne Konto** per Link mit Wartebereich, **Meeting-Links im Kalender**, optional **Aufzeichnung** (LiveKit Egress, MP4 oder nur Ton) mit **Transkript, Zusammenfassung und Aufgaben** |
| **Mail-Archiver** | Archiv durchsuchen (Volltext, Zeitraum, Konto, Ordner), Mails lesen, Anhänge/.eml laden, aus dem Archiv weiterleiten oder antworten – per persönlichem API-Schlüssel |
| **Paperless-ngx** | Eigener Bereich zum Durchsuchen, Ansehen und Versenden per Mail; im Editor Dokumente per Volltext, Korrespondent, Typ und Tag suchen und **anhängen** (Archiv-PDF oder Original) oder als **Freigabelink** mit Ablaufdatum einfügen; Mail-Anhänge per Klick **an Paperless übergeben** (Titel, Korrespondent, Dokumenttyp, Tags optional) – per persönlichem API-Token |
| **BookStack** | Bereich **Wiki**: Bücher, Kapitel und Seiten durchblättern, durchsuchen und lesen, Seiten per Mail senden (Link oder Inhalt); Wiki-Treffer in der Befehlspalette; im Editor und im Team-Chat **Seitenlinks einfügen**; im **KI-Chat** das Wiki als Quelle („Wiki“) mit klickbaren Zitaten – per persönlichem API-Token |
| **3CX** | Click-to-Call über die eigene Nebenstelle (3CX V20): Klick auf eine Telefonnummer startet den Anruf; eingehende Anrufe in Echtzeit mit Namen aus den Kontakten, verpasste mit „Zurückrufen“; Bereich **Telefon** mit Wahlfeld, laufendem Gespräch (Auflegen), eigenem Status, Anrufliste, 3CX-Telefonbuch und Kollegen mit Status; mehrere Anlagen, je Anlage allen, einzelnen Benutzern oder Gruppen zugewiesen; Zuordnung der Nebenstellen durch den Admin – auch automatisch per E-Mail-Adresse |
| **Zeiterfassung** | **Tag abschließen** (Lücken, Vorschläge aus Terminen, 3CX-Anrufen und gesendeten Mails mit einem Klick übernehmen, Projekt aus früheren Buchungen), **Termin als Zeit buchen**; Timer mit Start/Stopp – auch mehrere gleichzeitig, laufende Timer links im Menü sichtbar (links als Bereich **Zeiterfassung**, rechts als Panel in der Seitenleiste), Aufrunden auf 15 Minuten (einstellbar), Projektsuche auch nach Kunden, Zeiten nachtragen und bearbeiten (Dauer direkt, ±15 min, Zeitleiste), Wochen-/Monats-/Jahresansicht mit Tagessummen, gemeinsame Kunden → Projekte → Tätigkeiten mit Stundensätzen, Schlagworte, Auswertung mit Beträgen und CSV-Export |
| **Mein Tag** | Startseite mit Terminen, fälligen Aufgaben, wichtigen Mails, Wiedervorlagen, Chats, laufenden Timern und verpassten Anrufen auf einen Blick – welche Kalender in „Termine heute“ einfließen, lässt sich an der Kachel auswählen; unter *Einstellungen → Allgemein* als Startseite wählbar; Module steuern eigene Kacheln bei (`homeWidgets`) |
| **Wiedervorlage & Nachfassen** | Mails und Unterhaltungen auf später verschieben (Leseansicht, Rechtsklick, Taste `b`) – bis dahin verschwinden sie aus dem Posteingang und kommen dann als ungelesen mit Benachrichtigung zurück; beim Senden „Erinnern, wenn keine Antwort kommt“ (auch nachträglich), auf Wunsch mit Aufgabe – eine Antwort erledigt die Erinnerung von selbst |
| **Mailregeln & Newsletter** | Anbieterunabhängige Regeln unter *Einstellungen → Regeln* (Absender, Empfänger, Betreff, Anhang, Konto → verschieben, optional nur für ein Konto, gelesen, markieren, Aufgabe, Benachrichtigung erzwingen/unterdrücken), Regel direkt aus einer Mail, Teil von „Sichern & Übertragen“; **Newsletter aufräumen**: Absender mit Abmeldelink oder vielen Mails in allen oder ausgewählten Konten, Abbestellen mit einem Klick (RFC 8058, per Mail oder Link), alle Mails eines Absenders archivieren oder in den Papierkorb |
| **Team-Posteingang** | Gemeinsame Postfächer im Team bearbeiten: zuweisen bzw. übernehmen, Status (offen, in Arbeit, wartet, erledigt), interne Kommentare mit @-Erwähnung, Verlauf, Hinweis „sieht sich das gerade an / antwortet gerade“, Kennzeichen und Filter in der Mailliste, Webhook `teaminbox.changed` – siehe [Team-Posteingang](#team-posteingang) |
| **Firmenseiten** | Bereich **Firmen**: eine Seite je Firma (Domain) mit Ansprechpartnern aus den Kontakten, **gemeinsamen Notizen und Angaben** (z. B. Kundennummer, Vertrag – für das ganze Team), offenen Vorgängen, Monitoring, Fernwartung und dem ganzen Verlauf; Favoriten, zuletzt geöffnet, Treffer in der Befehlspalette; Sprung aus Absendermenü, Verlauf und Anrufkarte (Erweiterungspunkte `companyPanels`, `companyActions`) |
| **Monitoring (Checkmk)** | Bereich **Monitoring** mit allen aktuellen Problemen (unbehandelte zuerst), **quittieren**, **Wartung** einplanen, Zammad-Ticket aus dem Alarm; Hosts in Tellr Firmen zuordnen (Ordner, Host-Label, Host-Gruppe, Name) – dann stehen ihre Probleme auf der Firmenseite, im Verlauf und auf der **Anrufkarte**, wenn jemand von der Firma anruft; mehrere Sites, je Benutzer eigener Automationsbenutzer – siehe [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md#checkmk-monitoring) |
| **Fernwartung (AnyDesk)** | AnyDesk-IDs der Geräte je Firma (für das ganze Team), **Verbinden per Klick** auf der Firmenseite und der Anrufkarte, laufende Sitzung mit „Beenden“, Sitzungen im Verlauf und als Vorschlag im **Tagesabschluss** der Zeiterfassung |
| **Sichere Links** | Passwörter und Zugangsdaten per **verschlüsseltem Einmal-Link** weitergeben (im Mail-Editor, im Chat, unter *Einstellungen*): Verschlüsselung im Browser, Schlüssel nur im Link, wählbare Gültigkeit und Zahl der Abrufe, optional Passphrase, Nachricht beim Abruf, Widerrufen – siehe [Sichere Links](#sichere-links) |
| **Automationen** | „Wenn → Dann“ je Benutzer: bei **neuer Mail** (Postfach, Absender, Betreff), **verpasstem Anruf** (optional nur bei offenen Tickets des Anrufers) oder **neuem Monitoring-Problem** (Firma, Schwere) eine **Aufgabe** anlegen, eine **Chat-Nachricht** senden, ein **Zammad-Ticket** anlegen, benachrichtigen oder einen **Webhook** aufrufen – mit Platzhaltern, Probelauf, Protokoll und Obergrenze je Stunde (Hook `automationActions`) |
| **Kontakt-Verlauf** | Reiter „Verlauf“ bei jedem Kontakt und „Verlauf anzeigen“ per Klick auf den Absender: Mails, Termine, Anrufe, Aufgaben, Notizen, Archiv, Paperless-Dokumente und Zeiten zu einer Person oder ihrer ganzen Firma, chronologisch und filterbar (Hook `timelineSources`); **Besprechungsvorbereitung** im Termin und per „Vorbereiten“ in der Agenda; **Anruf mit Kontext**: eingehende 3CX-Anrufe zeigen letzte Mail, nächsten Termin und offene Vorgänge, „Zeit buchen“ startet einen Timer |
| **Terminbuchung** | Öffentliche Buchungsseiten (wie Calendly): Dauer, Ort (Tellr-Anruf, Teams/Google Meet, Telefon, vor Ort), Verfügbarkeit, Puffer, Vorlauf und Kalender festlegen – Besucher buchen ohne Anmeldung einen freien Termin, der direkt im Kalender landet, mit Einladung bzw. Bestätigungsmail und Storno-Link – siehe [Terminbuchung](#terminbuchung) |
| **Aufgaben-Board** | Aufgabenlisten als Kanban-Board; Tellr-eigene Listen mit Offen / In Arbeit / Erledigt, Drag & Drop und eigener Reihenfolge, Ansicht je Liste gemerkt |
| **Server-Sicherung** | Automatische, verschlüsselte Sicherung der ganzen Installation (Datenbank, Uploads, Chat-Dateien, Schlüssel) nach Zeitplan oder auf Knopfdruck – lokal, per WebDAV (z. B. Nextcloud) oder auf S3-kompatiblen Speicher, mit Aufbewahrung, Verlauf und Push bei Fehlern; Wiederherstellung offline per Skript – siehe [Server-Sicherung](#server-sicherung) |
| **Mandanten** | Mehrere abgeschottete Firmen oder Teams in einer Instanz: Benutzer sehen und erreichen im Chat, bei Anrufen, in Gruppen, Team-Postfächern und in der Zeiterfassung nur ihren Mandanten; Zuordnung neuer Benutzer über die (bestätigte) E-Mail-Domain; **Mandanten-Admins** verwalten die Benutzer ihres Mandanten; als Modul abschaltbar – siehe [Mandanten](#mandanten) |
| **Update-Hinweise** | Nach einem Server-Update bietet jede offene Tellr-Seite „Neu laden“ an; Admins sehen, wenn eine neuere Tellr-Version veröffentlicht ist (auch in *Admin → Übersicht*), Nutzer der [Desktop-App](#desktop-app) eine neuere App-Version – je Version ausblendbar. Tellr fragt dazu alle sechs Stunden die GitHub-Releases ab (`UPDATE_REPO`, `UPDATE_DESKTOP_REPO`); wer das nicht möchte, schaltet das Modul „Update-Hinweise“ unter *Admin → Module* ab |
| **Oberfläche** | Modernes, responsives Design (Desktop, Tablet, Smartphone mit eigener Mobil-Navigation), Hell/Dunkel/System, Befehlspalette (Strg/⌘+K), einklappbare Seitenleiste, installierbar als PWA oder als [Desktop-App](#desktop-app) (Links dort im Browser, in einer abgeschotteten Sandbox oder nach Rückfrage öffnen); **Einrichtungsassistent** führt neue Benutzer durch alle persönlichen Einstellungen, mit Rundgang durch Bereiche, Seitenleiste und Schnellaktionen |
| **Suche** | Lokaler Volltext-Index (Meilisearch) über alle Konten: Treffer in wenigen Millisekunden, Suche beim Tippen, tippfehlertolerant, Hervorhebung, Suchbefehle (`from:`, `to:`, `has:attachment`, `is:unread`, `in:sent`, `after:`/`before:` …), Mail-Treffer direkt in der Befehlspalette |
| **Komfort** | Senden rückgängig machen, später senden, Entwürfe automatisch speichern, **„Nicht gesendet“**: fehlgeschlagene Sendungen mit Hinweis in der Navigation, eigener Ansicht und Bearbeiten/Erneut senden/Verwerfen, Mailinhalt hell oder dunkel (Einstellung + Sonne/Mond je Nachricht), Tastaturkürzel, Dunkelmodus, PWA, Tracking-Schutz (externe Inhalte blockiert), Vorlagen/Textbausteine, Mehrbenutzer, mailto:-Links öffnen den Tellr-Editor (auch als Standard-Mailprogramm im Browser festlegbar) |

---

## Schnellstart (Docker)

Fertige Images für **amd64 und arm64** liegen in der GitHub Container Registry
(`ghcr.io/man-in-black/tellr`) – ein eigener Build ist nicht nötig:

```bash
cp .env.example .env          # PUBLIC_URL und MEILI_MASTER_KEY eintragen
docker compose up -d
```

Aktualisieren: `docker compose pull && docker compose up -d`.
Bestimmte Version statt `latest`: `TELLR_VERSION=1.0.0` in der `.env`.

Selbst aus dem Quellcode bauen:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

`MEILI_MASTER_KEY` schützt den mitgelieferten Suchindex (erzeugen z. B. mit `openssl rand -hex 32`).

Dann `http://localhost:8080` öffnen – der erste Benutzer wird Administrator.

Mit lokalem KI-Modell:

```bash
docker compose --profile ai up -d
docker compose exec ollama ollama pull llama3.1:8b
```

Alle Daten (SQLite-Datenbank, verschlüsselte Zugangsdaten, Uploads) liegen im Volume `tellr-data` (`/data`).
**Backup** = dieses Volume sichern. Ohne gesetztes `APP_SECRET` wird der Schlüssel in `/data/app-secret.key`
erzeugt – geht er verloren, sind gespeicherte Zugangsdaten nicht mehr lesbar.

### Hinter einem Reverse Proxy (empfohlen, HTTPS)

HTTPS ist Voraussetzung für Web Push, sichere Cookies und die meisten OAuth-Registrierungen.
`PUBLIC_URL` muss der externen Adresse entsprechen. Für Echtzeit-Ereignisse (SSE) darf der
Proxy nicht puffern – Beispiel nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;              # wichtig für /api/events (SSE) und KI-Streaming
    proxy_http_version 1.1;           # WebSockets für Anrufe (/api/meet/lk)
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;
    client_max_body_size 50m;
}
```

`$connection_upgrade` braucht im `http`-Block: `map $http_upgrade $connection_upgrade { default upgrade; '' close; }`.

**`TRUST_PROXY`:** Tellr glaubt `X-Forwarded-For`/`-Proto` standardmäßig nur Proxys auf **Loopback** (127.0.0.1/::1,
also nginx/Caddy auf demselben Host ohne Docker). Private Netze werden bewusst nicht automatisch vertraut: Clients im
Büro-LAN könnten ihre IP sonst fälschen, und bei Docker kommen Verbindungen über docker-proxy vom Docker-Gateway.

- **Docker + nginx/Caddy auf dem Host** (wie im Beispiel oben): Die Verbindung kommt über docker-proxy vom Gateway des
  Docker-Netzes, z. B. `172.17.0.1` oder `172.18.0.1` (`docker network inspect tellr_default` → *Gateway*). Dann
  `TRUST_PROXY=172.18.0.1` (bzw. `172.16.0.0/12`) setzen **und** den Port nur lokal veröffentlichen
  (`"127.0.0.1:8080:8080"` in `docker-compose.yml`) – sonst könnte jeder, der Port 8080 direkt erreicht, seine IP fälschen.
- **Proxy als Container im selben Docker-Netz:** dessen IP bzw. das Docker-Netz eintragen.
- **Proxy unter einer öffentlichen Adresse:** diese eintragen (`TRUST_PROXY=203.0.113.10`); ohne Proxy `TRUST_PROXY=false`.

Ist `TRUST_PROXY` falsch gesetzt, sieht Tellr nur die IP des Proxys, und Rate-Limits und Anmeldesperren pro IP treffen
**alle Benutzer gemeinsam** – Tellr meldet das einmalig im Log („Reverse Proxy erkannt …“). Nie `TRUST_PROXY=true`
setzen, wenn der Port zusätzlich direkt erreichbar ist.

Caddy: `tellr.example.com { reverse_proxy 127.0.0.1:8080 { flush_interval -1 } }` (WebSockets ohne weitere Angaben)

---

### Eigene Adresse für Externe (optional)

Soll Tellr selbst nur aus eigenen Netzen erreichbar sein (Firewall, Cloudflare …), fielen auch die Seiten für Externe
aus. Mit `PUBLIC_LINK_URL=https://link.example.com` bekommen sie eine zweite Adresse auf **demselben** Server:

| Adresse | Inhalt | erreichbar |
|---|---|---|
| `PUBLIC_URL` | alles wie bisher | nur eigene Netze |
| `PUBLIC_LINK_URL` | sichere Links (`/s/…`), Terminbuchung (`/book/…`), Gäste in Anrufen (`/join/…`), Chat-Einladungen (`/invite/…`), Anmeldung mit **Gastkonten** | überall |

- Neue Links zeigen auf die Adresse für Externe, ebenso die Links in Chat-Mails an Gäste. Tellr beantwortet dort nur die
  API-Aufrufe dieser Seiten und das, was Gastkonten ohnehin dürfen (Chat, Anrufe, Profil); alles andere ist 404.
- **Nur Gastkonten** können sich dort anmelden. Interne Konten bekommen auch mit richtigem Passwort „E-Mail oder Passwort
  falsch“, ihre Sitzungen und alle API-Tokens gelten dort nicht, und Fehlversuche sperren sie intern nicht aus.
- Die Adresse braucht einen **anderen Hostnamen** als `PUBLIC_URL`, und der Proxy muss den ursprünglichen `Host`
  (oder `X-Forwarded-Host`) weitergeben. Ein falscher Wert bricht den Start ab.
- Interne Benutzer kommen von der Anmeldeseite per „Zur internen Anmeldung“ zu `PUBLIC_URL`; Anruf-Links aus dem
  Kalender öffnet Tellr direkt.
- Bestehende Gäste melden sich unter der neuen Adresse einmal neu an und schalten Push-Benachrichtigungen dort neu ein.
- Ist unter *Admin → Anrufe* eine eigene LiveKit-Adresse eingetragen, muss auch sie für Gäste erreichbar sein, ebenso
  die Medien-Ports (TCP 7881, UDP 7882, ggf. TURN).

**Cloudflare Tunnel:** zweiten Hostnamen auf denselben Dienst (`http://localhost:8080`) legen, `PUBLIC_LINK_URL` setzen,
Tellr neu starten und die neue Adresse testen. Erst **danach** sperren (Netze anpassen, auch **IPv6**):

1. *Rules → Redirect Rules*, damit schon verschickte Links weiter gehen (läuft vor der Sperre):
   `http.host eq "tellr.example.com" and not ip.src in {203.0.113.0/24 2001:db8::/48} and (starts_with(http.request.uri.path, "/s/") or starts_with(http.request.uri.path, "/book/") or starts_with(http.request.uri.path, "/join/") or starts_with(http.request.uri.path, "/invite/") or starts_with(http.request.uri.path, "/chat"))`
   → dynamisch `concat("https://link.example.com", http.request.uri.path)`, Status 302, Query-String beibehalten.
2. *Security → Security rules (WAF)*, Aktion *Block*, auch für einen Office-Editor mit eigenem Hostnamen:
   `http.host in {"tellr.example.com" "office.example.com"} and not ip.src in {203.0.113.0/24 2001:db8::/48}`

Port 8080 darf nicht am Tunnel vorbei erreichbar sein, sonst greift die Sperre nicht.

#### Gateway in einem eigenen Container (optional)

Tellr prüft die Adresse für Externe selbst. Mit `docker-compose.extern.yml` kommt eine zweite, unabhängige Schranke davor:
der Container `tellr-extern` (gleiches Image, anderer Startbefehl) reicht nur eine **feste Liste** von Seiten und
API-Aufrufen an Tellr weiter. Er kennt weder Datenbank noch `.env` oder Schlüssel und erreicht im Docker-Netz nur Tellr.

```
link.example.com  → Proxy/Tunnel → tellr-extern (127.0.0.1:8081) → tellr
tellr.example.com → Proxy/Tunnel ────────────────────────────────→ tellr
```

1. In der `.env` `PUBLIC_LINK_URL` und `COMPOSE_FILE=docker-compose.yml:docker-compose.extern.yml` setzen (weitere
   Zusatzdateien mit `:` anhängen), dann `docker compose up -d`.
2. `curl -H 'Host: link.example.com' http://127.0.0.1:8081/api/app` muss `"external":true` liefern,
   `http://127.0.0.1:8081/api/users` „Nicht gefunden“.
3. Im Proxy bzw. Tunnel den Hostnamen für Externe von Port 8080 auf **8081** umstellen (mit WebSockets).

- **Zurück:** Hostnamen wieder auf 8080 zeigen lassen. Externe vorübergehend aussperren: `docker compose stop tellr-extern`.
- **Client-IP:** Das Gateway übernimmt aus `X-Forwarded-For` den Eintrag des letzten Proxys (`GATEWAY_PROXY_HOPS=1`; bei zwei
  hintereinander `2`) und meldet nur diese Adresse. Tellr vertraut dafür dem internen Netz `GATEWAY_SUBNET`
  (Vorgabe `172.30.255.0/29`), `TRUST_PROXY` bleibt unverändert. Port 8081 nicht nach außen veröffentlichen.
- **Grenzen:** Erlaubte Aufrufe verarbeitet weiterhin Tellr; steht Tellr, zeigt das Gateway „Gerade nicht erreichbar“.
  Die Medien der Anrufe laufen wie bisher direkt zu LiveKit.
- **Entwicklung:** Neue Gast-Routen gehören zusätzlich in `server/src/gateway.ts`; `npm run check:gateway` (auch in der CI)
  meldet jede Abweichung.

## Einrichtungsassistent

Neue Benutzer landen nach der ersten Anmeldung im **Einrichtungsassistenten** (`/onboarding`): Schritt für Schritt
durch alle persönlichen Einstellungen der eingeschalteten Module – Konten, Signaturen, Profil, Chat, KI … –, jeweils
mit kurzer Erklärung und dem passenden Einstellungsabschnitt direkt eingebettet. Erledigtes hakt Tellr automatisch
ab, Übersprungenes bleibt als Erinnerung links oben unter der Suche. Zum Schluss gibt es einen Rundgang durch die
Bereiche, die Seitenleiste rechts und die Schnellaktionen. Fortsetzen oder zurücksetzen unter
*Einstellungen → Einrichtung*. Bestehende Konten werden beim Update nicht in den Assistenten geschickt.

## Konten einrichten

> **Zugangsdaten in der Oberfläche:** Microsoft-/Google-App und KI-Backend lassen sich als Administrator unter
> **Admin → Dienste & Anmeldung** eintragen – inklusive Redirect-URI zum Kopieren, Einrichtungsanleitung und
> KI-Verbindungstest. Werte aus der `.env` gelten als Vorgabe, in der Oberfläche gesetzte Werte überschreiben sie
> sofort (ohne Neustart) und lassen sich jederzeit wieder auf die `.env` zurücksetzen. Geheimnisse werden
> verschlüsselt gespeichert und nie wieder angezeigt.

### Microsoft 365 (Azure / Entra ID)

**Automatisch (empfohlen):** *Admin → Dienste & Anmeldung → Microsoft 365 → Automatisch einrichten*.
Microsoft-365-Administrator (E-Mail) angeben, den angezeigten Code auf `microsoft.com/devicelogin` eingeben und
mit dem Admin-Konto anmelden (MFA wird unterstützt; Microsoft fragt dabei im Namen von „Microsoft Graph Command
Line Tools“ nach der Berechtigung, Apps zu verwalten). Tellr legt dann selbst an bzw. aktualisiert:
App-Registrierung mit Redirect-URI, alle unten genannten Graph-Berechtigungen, Unternehmensanwendung,
Administratorzustimmung für die Organisation und einen geheimen Clientschlüssel (24 Monate) – und trägt Client-ID,
Geheimnis und Tenant ein. Das Admin-Token wird nur für diesen Vorgang im Arbeitsspeicher gehalten. Benötigt wird die
Rolle *Globaler Administrator* (oder *Anwendungsadministrator* + *Administrator für privilegierte Rollen*).
Erneut ausführen erneuert den Clientschlüssel (der alte wird entfernt). Voraussetzung: `PUBLIC_URL` mit HTTPS
(oder `localhost`).

**Manuell:**

1. **Entra ID → App-Registrierungen → Neue Registrierung**
   - Kontotypen: je nach Bedarf (Single-Tenant → `MS_TENANT=<Tenant-ID>`, Multi-Tenant → `organizations` bzw. `common`)
   - Umleitungs-URI (Plattform **Web**): `https://<PUBLIC_URL>/api/oauth/callback`
2. **Zertifikate & Geheimnisse** → neuer geheimer Clientschlüssel → `MS_CLIENT_SECRET`, Anwendungs-ID → `MS_CLIENT_ID`
   (oder beides unter *Admin → Dienste & Anmeldung* eintragen)
3. **API-Berechtigungen → Microsoft Graph → Delegiert**:
   `openid profile email offline_access User.Read User.ReadBasic.All People.Read Mail.ReadWrite Mail.Send Mail.ReadWrite.Shared Mail.Send.Shared MailboxSettings.ReadWrite Calendars.ReadWrite Calendars.ReadWrite.Shared Contacts.ReadWrite Tasks.ReadWrite Files.ReadWrite.All OnlineMeetings.ReadWrite`
   (optional für Teams-Chats im Tellr-Chat: `Chat.ReadWrite`, für den Online-Status der Teams-Kontakte `Presence.Read.All`)
   → ggf. **Administratorzustimmung erteilen**.
4. In Tellr: *Einstellungen → Konten → Konto hinzufügen → Microsoft 365*.

**Freigegebene Postfächer:** In den Kontoeinstellungen die SMTP-Adressen der Shared Mailboxes eintragen.
Voraussetzung in Exchange: *Vollzugriff* (lesen) und *Senden als* bzw. *Senden im Auftrag* (senden) für den Benutzer.
Die Postfächer erscheinen dann als eigene Ordnerbäume und als Absender-Identitäten.

**Teams:** Termine mit „Online-Meeting“ werden als Teams-Besprechung angelegt; im Editor fügt
„Online-Meeting“ einen Teams-Link direkt in die Mail ein.

### Google Workspace / Gmail

1. [Google Cloud Console](https://console.cloud.google.com/) → Projekt anlegen
2. **APIs aktivieren:** Gmail API, Google Calendar API, People API, Google Tasks API, Google Drive API, Google Meet REST API
3. **OAuth-Zustimmungsbildschirm** konfigurieren (intern für Workspace, sonst Testnutzer eintragen)
4. **Anmeldedaten → OAuth-Client-ID → Webanwendung**, autorisierte Weiterleitungs-URI:
   `https://<PUBLIC_URL>/api/oauth/callback` → `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
   (oder unter *Admin → Dienste & Anmeldung* eintragen)

> Hinweis: Der volle Gmail-Scope (`https://mail.google.com/`) ist ein „eingeschränkter“ Scope. Für
> interne Workspace-Apps oder Testnutzer ist das unproblematisch; eine öffentliche Veröffentlichung
> erfordert Googles Sicherheitsprüfung.

### IMAP / SMTP

*Konto hinzufügen → IMAP / SMTP*. „Automatisch ermitteln“ schlägt Server anhand der E-Mail-Adresse vor.
Bei Anbietern mit 2FA (Gmail, iCloud, Outlook.com …) ein **App-Passwort** verwenden.
„Gesendete in ‚Gesendet‘ ablegen“ deaktivieren, falls der Server das selbst tut.

### CalDAV / CardDAV, Nextcloud, WebDAV

- **CalDAV/CardDAV:** Server-URL (Discovery über `/.well-known/caldav` bzw. Basis-URL), Benutzer, Passwort.
- **Nextcloud:** nur Server-URL + Benutzer + **App-Passwort** (Nextcloud → Einstellungen → Sicherheit).
  Kalender, Kontakte, Aufgaben und Dateien (inkl. Freigabelinks) werden automatisch eingebunden.

---

## S/MIME

*Einstellungen → S/MIME*: eigenes Zertifikat als `.p12`/`.pfx` (oder PEM mit Schlüssel) hochladen.
Der private Schlüssel wird verschlüsselt in der Datenbank gespeichert. Im Editor lassen sich
**Signieren** und **Verschlüsseln** pro Nachricht einschalten. Eingehende signierte Mails werden geprüft
und die Zertifikate der Absender automatisch gespeichert – damit kann man ihnen anschließend
verschlüsselt antworten.

Vertrauensbasis für die Prüfung:
- System-CA-Bundle (`SMIME_CA_FILE`, Standard `/etc/ssl/certs/ca-certificates.crt` – enthält nur TLS-Wurzeln)
- Mozilla-Wurzeln mit E-Mail-Vertrauensbit (`server/assets/smime-roots.pem`, z. B. Sectigo, HARICA,
  D-Trust, Telekom, GlobalSign Secure Mail); aktualisieren mit `npm run update-smime-roots --workspace server`
- die Wurzelzertifikate aus der Kette der eigenen hochgeladenen `.p12`/`.pfx`
- optional eine eigene PEM-Datei mit weiteren CAs, z. B. einer Firmen-CA: `SMIME_EXTRA_CA_FILE`

Ist die Signatur intakt, das Zertifikat aber nicht vertrauenswürdig, erscheint ein gelber Hinweis
mit Grund und ausstellender CA statt „Signatur ungültig". Funktioniert über alle Kontotypen hinweg
(Graph/Gmail/IMAP senden dann die fertige MIME-Nachricht).

## OpenPGP

*Einstellungen → PGP*: eigenen Schlüssel **erzeugen** (Curve25519) oder einen vorhandenen **importieren**
(ASCII-armored, z. B. aus Thunderbird oder `gpg --export-secret-keys --armor`; die Passphrase entsperrt ihn einmalig,
gespeichert wird er wie S/MIME-Schlüssel verschlüsselt in der Datenbank). Den **öffentlichen Schlüssel** lädt man dort
herunter und gibt ihn weiter.

- **Senden:** im Editor unter **PGP** „Signieren“ und/oder „Verschlüsseln“ wählen (nicht zusammen mit S/MIME).
  Tellr sendet PGP/MIME (RFC 3156) und verschlüsselt immer auch an den eigenen Schlüssel, damit die Kopie in
  „Gesendet“ lesbar bleibt. Fehlt der Schlüssel eines Empfängers, sucht Tellr ihn automatisch im **Web Key Directory**
  seines Mailanbieters (z. B. Proton, mailbox.org, Posteo, viele Firmen-Domains); sonst bricht der Versand ab, statt
  unverschlüsselt zu senden. Verschlüsselt mit Bcc wird abgelehnt (der Umschlag nennt alle Empfänger).
- **Empfangen:** PGP/MIME- und Inline-PGP-Mails werden entschlüsselt und Signaturen geprüft – mit dem gespeicherten
  Schlüssel des Absenders. Unbekannte Schlüssel ergeben einen gelben Hinweis statt „gültig“.
- **Schlüssel von Empfängern:** einfügen, per WKD bzw. bei `keys.openpgp.org` (nur auf Wunsch) suchen oder per Klick
  aus einem Mail-Anhang (`.asc`) übernehmen. Den Fingerabdruck sollte man einmal mit dem Gegenüber vergleichen.
- Antworten auf verschlüsselte Mails werden wieder mit demselben Verfahren verschlüsselt; Entwürfe verschlüsselter
  Nachrichten landen nie unverschlüsselt im Postfach.

## Sichere Links

Für Passwörter, WLAN-Schlüssel oder Zugangsdaten, die nicht im Klartext in einer Mail stehen sollen:
im Mail-Editor das **Schlüssel-Symbol** (markierter Text wird zum Inhalt), im Chat *Anhängen → Sicheren Link einfügen*
oder *Einstellungen → Sichere Links*.

- Der Browser verschlüsselt den Inhalt (AES-256-GCM); der Schlüssel steht nur im Teil des Links nach `#` und erreicht
  den Server nie. Optional zusätzlich eine **Passphrase** (getrennt mitteilen).
- Gültigkeit (1 Stunde bis 30 Tage) und Zahl der Abrufe (1–10) sind wählbar. Erst der Klick auf „Anzeigen“ zählt –
  Linkvorschauen von Chat- und Mailprogrammen verbrauchen den Link nicht.
- Nach dem letzten Abruf, nach Ablauf oder beim Widerrufen löscht Tellr den verschlüsselten Inhalt; der Absender
  bekommt bei jedem Abruf eine Nachricht (in Tellr und per Push).
- Die Abrufseite `/s/<id>` ist öffentlich (ohne Anmeldung) und je Netz begrenzt.

## KI-Assistent

Standardmäßig wird Ollama unter `AI_BASE_URL` angesprochen (`http://ollama:11434` im Compose-Profil `ai`).
Ebenso möglich: jede **OpenAI-kompatible API** (LM Studio, vLLM, LocalAI …) mit `AI_BACKEND=openai`.
Das Modell lässt sich pro Benutzer in *Einstellungen → KI-Assistent* wählen. Mails verlassen dabei
nie die eigene Infrastruktur (sofern das LLM lokal läuft).

Empfehlungen: `llama3.1:8b`, `qwen2.5:7b`, `mistral-nemo` (gutes Deutsch), mit GPU auch größere Modelle.

**Modellfreigabe:** Unter *Admin → KI-Modelle* (nur Super-Admins) legt die Administration fest, welche Modelle
zur Auswahl stehen – global für alle und als Ausnahme je Benutzer (erben, alle oder eine eigene Liste). Der Server
erzwingt die Freigabe bei allen KI-Funktionen, auch für Super-Admins. Modelle, die der KI-Server gerade nicht
anbietet (etwa nach einem Wechsel des Anbieters), überspringt Tellr und nimmt das nächste erlaubte.

**Mehrere KI-Server:** Unter *Admin → KI-Server* legen Super-Admins weitere Server an (Ollama oder
OpenAI-kompatibel, mit API-Schlüssel und Standardmodell) und weisen sie allen, einzelnen Benutzern oder Gruppen
zu. Der Server aus `AI_BASE_URL` bzw. *Dienste & Anmeldung* heißt dort „Standard“ und steht allen offen. Benutzer
wählen in *Einstellungen → KI-Assistent* ihren eigenen KI-Server und – je Postfach – einen abweichenden Server
samt Modell (z. B. Postfach A über das interne Ollama, Postfach B über eine OpenAI-kompatible API). Es gilt:
Wahl des Postfachs → Wahl des Benutzers → Standard. Inhalte eines Postfachs (Mails, Termine, Aufgaben) gehen nur
an dessen Server: Aktionen, Antwortvorschläge, KI-Triage und Briefings nutzen den Server des jeweiligen Kontos,
und Chat-Suche, Wochenrückblick und Briefing beziehen nur Postfächer desselben Servers ein. Ist der gewählte
Server nicht (mehr) nutzbar (gelöscht, deaktiviert, nicht mehr zugewiesen), schlägt der Aufruf mit einer
Meldung fehl – Tellr weicht nie still auf einen anderen Server aus. Dasselbe gilt, wenn das Postfach oder Briefing
eines Inhalts nicht mehr existiert oder eine Antwort über ein Absenderkonto mit anderem KI-Server läuft als die
ursprüngliche Mail. Ein begonnener KI-Chat bleibt bei dem Server, an den sein Verlauf ging. Fällt ein Server aus, pausiert die KI-Triage
nur dessen Postfächer. Die Modellfreigabe unter *KI-Modelle* gilt für den Standard-Server; auf weiteren Servern
regelt die Zuweisung, wer sie nutzt.

### KI-Chat

Seitenpanel rechts (nicht modal – Liste und Mail bleiben bedienbar), geöffnet über **KI-Chat** in der
Seitenleiste, die Befehlspalette (Strg+K → „KI-Chat“) oder mobil über „Mehr“. Wie die **Kalender-Leiste** lässt
es sich über die Pinnadel **anpinnen**: Dann sitzt es neben dem Inhalt, und Liste und Lesefenster rücken zur Seite,
statt verdeckt zu werden; die Breite lässt sich am linken Rand ziehen (beides merkt sich der Browser):

- **Global:** freie Fragen an das Modell. Mit **Postfach durchsuchen** (Standard) formuliert die KI zu jeder
  Frage eine Suchanfrage (inkl. `from:`, `after:` …), durchsucht den Suchindex bzw. live die Konten, liest die
  besten Treffer und antwortet mit Quellenangaben `[1]`, `[2]` – ein Klick öffnet die Mail.
- **Zu einer Mail / Unterhaltung:** KI-Menü (✨) in der Leseansicht bzw. Konversationsansicht →
  „Im KI-Chat fragen …“. Die Mail bzw. der ganze Verlauf ist dann Kontext aller Fragen; Antworten lassen sich
  direkt **als Antwort** öffnen.
- Modell pro Chat umschaltbar.
- **Gespeicherte Chats:** Jeder Chat wird automatisch pro Benutzer auf dem Server gespeichert (SQLite, Tabelle
  `ai_chats`). Über das Verlaufs-Symbol im Panel lassen sich frühere Chats durchsuchen, öffnen, umbenennen und
  löschen; ein Chat zu einer Mail bzw. Unterhaltung wird beim erneuten Öffnen wieder aufgenommen.
  Aufbewahrung in *Einstellungen → KI-Assistent* (7/30/90 Tage, 1 Jahr, unbegrenzt; Standard 90 Tage nach der
  letzten Nachricht) – die Chats enthalten zitierte Mailinhalte.
- API: `POST /api/ai/chat` mit `{ messages, context?, searchMailbox?, model? }`, Antwort als NDJSON-Stream
  (`status`, `sources`, `delta`, `error`, `done`). Gespeicherte Chats: `GET/DELETE /api/ai/chats`,
  `GET/PUT/PATCH/DELETE /api/ai/chats/:id`, `GET /api/ai/chats/by-key?key=…`.

### KI-Triage

*Einstellungen → KI-Triage* (pro Benutzer, standardmäßig aus): Jede neue Mail im Posteingang wird im
Hintergrund vom Sprachmodell eingeordnet – **Priorität** hoch/normal/niedrig und eine **Kategorie**
(Vorgabe: Aktion erforderlich, Antwort erwartet, Termin, Rechnung & Finanzen, Info, Benachrichtigung,
Newsletter, Werbung, Persönlich, Sonstiges – frei änderbar). Dazu lassen sich eigene Regeln
(„Mails von @kunde.de sind immer hoch“), ein eigenes (kleines, schnelles) Modell und ausgenommene
Konten festlegen. Die Automatik ordnet nur **neu eingehende** Mails ein; beim Einschalten werden
zusätzlich die 30 neuesten Mails je Konto eingeordnet. Ältere Mails: „Posteingang jetzt einordnen“
in den Einstellungen, in der Nachrichtenliste über das Sortier-Symbol („Nicht eingeordnete einordnen“)
oder per Mehrfachauswahl → „Mit KI einordnen“.

- **Liste:** Etikett mit Kategorie; Pfeil nach oben/rot = hoch, Pfeil nach unten/grau = niedrig, Haken =
  erledigt. Filter **Wichtig** zeigt offene Mails mit hoher Priorität. Über das Sortier-Symbol oben rechts
  in der Liste: **nach Priorität sortieren** und nach Hoch/Normal/Niedrig/Erledigt/ohne Einordnung
  filtern (auch per URL, `?sort=priority&prio=high`). Filter und Sortierung arbeiten auf den geladenen
  Nachrichten (Filter: die neuesten 300 der Ansicht).
- **Leseansicht:** Priorität, Kategorie und Begründung über dem Inhalt. Über *Ändern* bzw. das
  Etikett-Symbol: **mit KI neu einordnen**, **als erledigt markieren**, Priorität/Kategorie von Hand
  überschreiben oder die Einordnung entfernen. Von Hand gesetzte Werte überschreibt die Automatik nicht.
- **Unterhaltungen:** Das Etikett zeigt die höchste noch offene Priorität. Steht nach einer Mail eine
  eigene Antwort im Verlauf (auch aus „Gesendet“ nachgeladen) oder ist sie als beantwortet markiert,
  gilt sie als erledigt. Die Aktionsleiste der Unterhaltung ordnet alle eingehenden Nachrichten auf
  einmal neu ein oder überschreibt sie; dazu kommen die **KI-Tools für den ganzen Verlauf**
  (zusammenfassen, Antwort auf die letzte Nachricht vorschlagen, Aufgaben & Termine erkennen).
- Ergebnisse kommen per Echtzeit-Ereignis `mail.triage` in den Browser – und als gleichnamiger
  **Webhook**, z. B. um wichtige Mails in n8n weiterzuverarbeiten.
- Einordnungen liegen in der Tellr-Datenbank (nicht beim Mail-Anbieter) und werden nach
  `AI_TRIAGE_RETENTION_DAYS` (Standard 180) gelöscht. Es läuft standardmäßig eine Einordnung
  gleichzeitig (`AI_TRIAGE_CONCURRENCY`), damit ein lokales Modell nicht überlastet wird.
- **Speicher:** Bei Ollama wird das Modell nach jeder eingeordneten Mail wieder entladen (`keep_alive: 0`)
  und belegt danach weder RAM noch VRAM. Dafür wird es für jede Mail neu geladen, größere Stapel
  dauern also länger.
- **Wiederholungen:** Lässt sich das Modell nicht laden oder ist der KI-Server nicht erreichbar, wird
  die Mail bis zu 4-mal versucht. Dazwischen pausiert die Warteschlange 15 s, 1 min und 3 min.
  Die Einstellungsseite zeigt den Fehler und den nächsten Versuch. Was danach noch scheitert (auch
  unbrauchbare Antworten des Modells), steht dort als **fehlgeschlagen** mit Betreff, Absender und
  Fehler – per *Wiederholen* gesammelt neu einreihen oder *Verwerfen*. Die Liste übersteht einen Neustart.
- **Stoppen:** Solange eingeordnet wird, bricht *Stoppen* in den Einstellungen alle wartenden und
  laufenden Einordnungen des Benutzers ab und entlädt das Modell. Neue Mails werden danach weiter
  eingeordnet, solange die Automatik eingeschaltet ist.
- Mit `AI_BACKEND=openai` und einem **externen** Anbieter gehen Absender, Betreff und Anfang jeder
  neuen Mail an diesen Dienst – die Einstellungsseite weist darauf hin.

## Benutzer, Admin-Bereich & 2FA

- Der erste Benutzer wird Administrator. Weitere Benutzer legt der Admin im **Admin-Bereich** an
  (optional mit Pflicht zur Passwortänderung bei der ersten Anmeldung) oder man erlaubt die Selbstregistrierung.
- **2FA:** *Einstellungen → Sicherheit* → QR-Code mit einer Authenticator-App scannen (Aegis, Google/Microsoft
  Authenticator, 1Password, Bitwarden …). Wiederherstellungscodes sicher aufbewahren. Per Richtlinie kann 2FA für
  alle verpflichtend gemacht werden – Benutzer ohne 2FA werden dann nach dem Login durch die Einrichtung geführt.
- **SSO (OpenID Connect):** Tellr lässt sich hinter Authentik, Keycloak, Zitadel, Entra ID & Co. stellen –
  *Admin → Dienste & Anmeldung → Anmeldung per SSO* (oder `OIDC_*` in der `.env`). Redirect-URI beim Anbieter:
  `<PUBLIC_URL>/api/auth/sso/callback`. Benutzer werden über die SSO-Kennung, beim ersten Login über die
  E-Mail-Adresse zugeordnet und auf Wunsch automatisch angelegt; optional nur Mitglieder einer Gruppe zulassen und
  Admin-Rechte aus einer Gruppe übernehmen (Claim `groups`). Mit „Anmeldung mit Passwort erlauben“ = aus ist Tellr
  nur noch per SSO erreichbar; Administratoren behalten die Passwort-Anmeldung (mit 2FA) als Notzugang. Der zweite
  Faktor liegt bei SSO-Anmeldungen beim Anbieter, die 2FA-Pflicht in Tellr gilt dann nur für Passwort-Anmeldungen.
  API-Tokens und Gast-Links für Meetings funktionieren unabhängig davon weiter.
  Automatisch verknüpft wird per E-Mail nur, wenn die Adresse des Tellr-Kontos von der Administration stammt (nicht
  selbst gewählt) und der Anbieter sie nicht als unbestätigt meldet; per SSO neu angelegte Konten gelten nur mit
  `email_verified = true` als bestätigt.
  **Authentik:** Als Icon der Application (*UI settings → Icon*) passt `<PUBLIC_URL>/app-icon.svg`
  (oder `/app-icon.png`, 512 × 512 px) – als URL eintragen oder die Datei hochladen.
  Die mitgelieferte Zuordnung für den Scope `email` („authentik default OAuth Mapping: OpenID 'email'“)
  meldet jede Adresse als `email_verified = false`. Bestehende Tellr-Konten – auch der Administrator aus der
  Ersteinrichtung – werden dann nicht verknüpft; die Anmeldung endet mit `?sso_error=failed`, im Log steht „Der Anbieter
  meldet die E-Mail-Adresse als nicht bestätigt – automatische Verknüpfung abgelehnt“. Abhilfe: unter *Customization →
  Property Mappings* eine eigene Scope-Zuordnung mit Scope-Name `email` und dem Ausdruck
  `return {"email": request.user.email, "email_verified": True}` anlegen und im Provider (*Advanced protocol
  settings → Scopes*) statt der Standard-Zuordnung auswählen. Nur sinnvoll, wenn Benutzer ihre Adresse in Authentik
  nicht selbst ändern können – sonst wäre „bestätigt“ falsch und eine Kontoübernahme über eine fremde Adresse möglich.
  Beim Verknüpfen setzt Tellr ein Zufallspasswort und beendet alle Sitzungen; ein Super-Admin kann sich unter
  *Admin → Benutzer → Passwort setzen* danach wieder ein eigenes Passwort als Notzugang vergeben.
  **Nach dem Update prüfen:** Ältere Konten, deren Adresse der Benutzer selbst gewählt hat, erkennt Tellr nur aus dem
  Audit-Log (Registrierung, Gast-Beitritt, Adressänderung im Profil – Aufbewahrung 365 Tage). Länger zurückliegende
  Fälle sind nicht markiert und würden bei einer SSO-Anmeldung mit derselben Adresse verknüpft. Deshalb unter
  *Admin → Benutzer* (Filter „SSO noch nicht verknüpft“) die Konten ohne SSO-Verknüpfung durchsehen; im Bearbeiten-Dialog
  zeigt Tellr „E-Mail vom Benutzer selbst gewählt“ an. Wer eine fremde Adresse eingetragen haben könnte, bekommt eine
  von der Administration gesetzte Adresse (oder das Konto wird vor dem Einschalten von SSO verknüpft bzw. geprüft).
- **Rollen:** Unter *Admin → Rollen* lassen sich Rechte gezielt vergeben, ohne jemanden zum Super-Admin zu machen –
  etwa Benutzer verwalten oder je Modul die Anbindung einrichten bzw. verwalten (z. B. mailcow, 3CX, Team-Postfächer).
  Rollen werden in *Admin → Benutzer* angezeigt und dort direkt zugewiesen; wer Rollen vergeben darf, kann nur
  Rechte weitergeben, die er selbst hat.
- **Links in der Desktop-App:** Unter *Admin → Richtlinien → Links* legt die Administration fest, wie
  [Tellr Desktop](#desktop-app) Links auf fremde Seiten öffnet (Browser, Sandbox oder nachfragen) und ob Benutzer
  das selbst ändern dürfen.
- **Audit-Log:** Anmeldungen (auch fehlgeschlagene), 2FA-Änderungen, Admin-Aktionen, Tokens und Konten werden
  protokolliert (Aufbewahrung 365 Tage).
- **Module:** Unter *Admin → Module* lassen sich Module ein- und ausschalten (z. B. Chat, Anrufe, KI-Triage, 3CX).
  Die Änderung wirkt nach einem Neustart – im Docker-Container direkt per Knopf „Jetzt neu starten“
  (die Restart-Richtlinie startet Tellr wieder). Per `TELLR_MODULES`/`TELLR_DISABLED_MODULES` festgelegte
  Module sind dort nicht schaltbar. Dort lässt sich auch festlegen, aus welchen Netzen (IP-Adressen)
  jedes Modul erreichbar ist – Änderungen mit 2FA-Code –, siehe [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md#zugriff-nur-aus-bestimmten-netzen).

### Mandanten

Unter *Admin → Mandanten* (nur Super-Admins) lassen sich mehrere voneinander abgeschottete Mandanten anlegen – mit
Namen und E-Mail-Domains. Alle bestehenden Benutzer liegen im Mandanten „Standard“; solange es keinen weiteren gibt,
ändert sich nichts. Benutzer sehen und erreichen dann nur noch Personen ihres Mandanten: Personensuche, neue
Unterhaltungen und Gruppen, Erwähnungen, Online- und Statusanzeige, Anrufe, Gruppen, Team-Postfächer und die
Stammdaten der Zeiterfassung (Kunden, Projekte, Tätigkeiten) sind je Mandant getrennt – jeweils serverseitig.
Neue Benutzer landen im Mandanten ihrer E-Mail-Domain, wenn die Adresse bestätigt ist (von einem Super-Admin
angelegt oder per SSO mit `email_verified`); selbst registrierte Konten kommen in den Standardmandanten, Gäste in den
Mandanten der einladenden Person. Super-Admins verschieben Benutzer unter *Admin → Benutzer*;
dabei werden Gruppen des alten Mandanten gelöst und persönlich zugewiesene Dienste, Nebenstellen und fremde Postfächer
entzogen (abwählbar mit „Direkte Zuweisungen behalten“, z. B. wenn ein ganzes Team umzieht). Bestehende Gruppen
bleiben nach einem Verschieben für ihre Mitglieder nutzbar (neue Mitglieder kommen nur aus dem Mandanten der Gruppe),
Direktnachrichten über Mandantengrenzen nur noch lesbar.

Die Berechtigung **Mandanten-Admin** (über *Admin → Rollen*) erlaubt, die Benutzer des eigenen Mandanten zu
verwalten – anlegen und einladen, sperren, Passwort und 2FA zurücksetzen, Rollen vergeben, deren Rechte man selbst
hat – und das Audit-Log des Mandanten zu lesen. Super-Admins und Benutzer mit weitergehenden Rechten bleiben tabu.
Richtlinien und Modul-Anbindungen (in der Rollenverwaltung als „instanzweit“ gekennzeichnet) gelten weiterhin für alle.

Die Mandanten sind ein eigenes Modul (`tenants`). Wer sie nicht braucht, schaltet es unter *Admin → Module* ab (wirkt
nach einem Neustart) – das geht nur, wenn alle Benutzer im Mandanten „Standard“ sind. Ohne Modul gibt es keine
Mandanten-Verwaltung und keine Domain-Zuordnung mehr; die Berechtigung heißt dann „Benutzer-Admin“.

## REST-API & Webhooks

```bash
# Token erstellen: Einstellungen → API & Webhooks
curl -H "Authorization: Bearer kvt_…" https://tellr.example.com/api/accounts
curl -H "Authorization: Bearer kvt_…" "https://tellr.example.com/api/mail/unified?limit=20"
```

- Scopes: `read` (GET), `write` (ändernde Aufrufe, z. B. Mail senden), `admin` (`/api/admin/*` und die Admin-Funktionen
  der Module, nur für Admins).
- Vollständige, interaktive Dokumentation: **`/api/docs`** (OpenAPI 3, JSON unter `/api/docs/json`).
- **Webhooks** senden Ereignisse (`mail.new`, `calendar.reminder`, `send.status` …) als JSON-POST.
  Prüfung der Echtheit: `X-Tellr-Timestamp` (Unix-Sekunden) und
  `X-Tellr-Signature-V2: sha256=<HMAC-SHA256(secret, "<timestamp>.<body>")>` – HMAC über Zeitstempel, Punkt und den
  unveränderten Body berechnen, zeitkonstant vergleichen und Zeitstempel älter als 5 Minuten ablehnen (Schutz vor
  Wiedereinspielen). Der alte Header `X-Tellr-Signature: sha256=<HMAC-SHA256(secret, body)>` wird zur Kompatibilität
  weiter mitgesendet. Webhooks folgen keinen Weiterleitungen; Ziele in internen Netzen sind gesperrt, sofern die
  Administration sie nicht unter *Richtlinien → Interne Ziele* freigibt (oder per `INTERNAL_TARGETS`).

## mailcow, Mail-Archiver, Paperless, BookStack, Zammad & Checkmk

Details zur Einrichtung: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

- **mailcow:** Im Admin-Bereich die mailcow-Instanz mit einem **Read-Write-API-Key** hinterlegen
  (in mailcow: *Konfiguration → Zugang → API*, Tellr-IP freischalten).
- **Mail-Archiver:** API im Archiver aktivieren (`Api__Enabled=true`), unter *Admin → Mail-Archiver* eine oder mehrere
  Instanzen anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen; jeder Benutzer hinterlegt je Instanz seinen
  persönlichen API-Schlüssel unter *Einstellungen → Mail-Archiv*.
- **Paperless-ngx:** Instanzen unter *Admin → Paperless* anlegen und zuweisen (`PAPERLESS_URL` legt beim ersten Start eine
  Instanz „Standard“ für alle an), jeder Benutzer hinterlegt je Instanz seinen API-Token aus Paperless
  (*Mein Profil → API-Auth-Token*) unter *Einstellungen → Paperless*.
- **BookStack:** Instanzen unter *Admin → BookStack* anlegen und zuweisen (oder `BOOKSTACK_URL`), jeder Benutzer hinterlegt
  je Instanz Token-ID und Secret aus BookStack (*Mein Konto → Zugriff & Sicherheit → API-Token*) unter *Einstellungen → BookStack*.
- **Zammad:** Instanzen unter *Admin → Zammad* anlegen und zuweisen (oder `ZAMMAD_URL`), jeder Benutzer hinterlegt
  je Instanz einen Zugriffstoken aus Zammad (*Profil → Token-Zugriff*, Berechtigung `ticket.agent`) unter *Einstellungen → Zammad*.
- **Checkmk:** Sites unter *Admin → Checkmk* anlegen und zuweisen (oder `CHECKMK_URL`, Adresse mit Site-Namen), jeder
  Benutzer hinterlegt je Site Benutzernamen und Automation-Secret unter *Einstellungen → Checkmk*; welche Hosts zu
  welcher Firma gehören, legt man auf der Firmenseite unter *Monitoring → Zuordnung* fest.
- Bei allen fünf können Benutzer zusätzlich **eigene Instanzen** verbinden (nur für sie sichtbar); bei mehreren
  eingerichteten Instanzen wählen sie in den Bereichen und Dialogen, mit welcher sie arbeiten.

## Team-Chat

Unter **Chat** schreiben sich alle Benutzer einer Tellr-Instanz direkt oder in Gruppen – ohne externen Dienst.
Nachrichten werden als Markdown gespeichert; die Eingabe ist ein WYSIWYG-Editor, der Kürzel wie `**fett**`,
`_kursiv_`, `` `Code` ``, `> Zitat`, `- Liste` oder ```` ``` ```` beim Tippen umsetzt (alternativ über die Formatleiste).
Dateien und Bilder lassen sich anhängen, einfügen oder ablegen; sie liegen unter `/data/chat-files` und sind nur für
Mitglieder der Unterhaltung abrufbar. Gruppen-Admins können Mitglieder verwalten und Nachrichten moderieren.
**Erwähnungen:** Ein `@` im Eingabefeld schlägt die Mitglieder der Unterhaltung vor (im Tellr-Chat mit dem
E-Mail-Namen, z. B. `@max.mustermann`), in Gruppen zusätzlich `@all` (Mattermost auch `@channel`/`@here`;
Teams-Chats nur einzelne Personen). Erwähnungen werden im Verlauf hervorgehoben und melden sich auch in
stummgeschalteten Unterhaltungen.
Benachrichtigungen (Hinweis, Desktop, Ton, Web Push) stellt jeder unter *Einstellungen → Chat* ein; eine
Desktop-Benachrichtigung kommt auch, wenn Tellr zwar sichtbar, aber nicht das aktive Fenster ist. Ungelesene
Nachrichten zählt ein Badge an **Chat**, ungelesene Mails im Sammel-Posteingang eines an **Mail**.
**E-Mail bei ungelesenen Nachrichten** (wie bei Teams): Schaltet ein Administrator es unter *Admin → Richtlinien* frei,
bekommt jeder, der offline ist und Nachrichten nicht innerhalb der Wartezeit (Vorgabe 30 Minuten) liest, eine Mail mit
Absender, Anzahl, kurzer Vorschau und Link direkt in die Unterhaltung. Tellr verschickt sie über das eigene Postfach des
Empfängers an ihn selbst (kein SMTP nötig; die Mail liegt daher auch in dessen Gesendet-Ordner). Danach kommt erst wieder
eine, wenn man zwischendurch online war oder vier Stunden vergangen sind. Stummgeschaltete Unterhaltungen und reine
Thread-Antworten zählen nicht; abschalten bzw. eigene Wartezeit unter *Einstellungen → Chat*.
Auch **Gäste** werden benachrichtigt (abschaltbar): über das Postfach der Person, die sie eingeladen hat (sonst einer, die
ihnen geschrieben hat), an ihre selbst angegebene Adresse – deshalb ohne Nachrichtentexte, nur Absender, Anzahl und Link.
Unterhaltungen lassen sich **als ungelesen** markieren, Unterhaltungen und einzelne Nachrichten als **wichtig**
(Filter „Wichtig“); aus jeder Nachricht entsteht per Vorlage (Rückruf, Antworten, Nachfassen, Erledigen) eine
Aufgabe in der Liste „Chat“, die an der Nachricht und im Kopf der Unterhaltung angezeigt wird. Markierungen und
Aufgaben speichert nur Tellr – auch bei Mattermost, Talk und Teams. Die **Suche** lässt sich auf eine Unterhaltung
(Lupe im Kopf) oder eine Person eingrenzen.
Abschalten für die ganze Instanz: `TELLR_DISABLED_MODULES=chat`.

**Mattermost, Nextcloud Talk & Teams:** Zusätzlich kann jeder Benutzer unter *Einstellungen → Chat → Verbundene Dienste*
seine Mattermost- bzw. Talk-Konten sowie die Teams-Chats eines Microsoft-365-Kontos anbinden. Deren Direktnachrichten, Gruppen und Kanäle erscheinen in derselben
Chat-Liste (mit Kennzeichnung und Filter) und lassen sich dort lesen und beantworten – inkl. Antworten, Reaktionen,
Bearbeiten/Löschen, Dateien, Suche und neuer Unterhaltungen. Details: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md#mattermost-nextcloud-talk--teams-im-chat).
Nur die Anbindungen abschalten: `CHAT_BRIDGES=false`.

### Anrufe (Audio, Video, Bildschirm, Whiteboard)

In Tellr-Unterhaltungen starten die Knöpfe 📞/🎥 im Kopf einen Anruf; die anderen Mitglieder klingeln (mit Web Push)
und nehmen per Klick an. Im Anruf: Mikrofon/Kamera samt Geräteauswahl, **Bildschirm freigeben**, gemeinsames
**Whiteboard** (Excalidraw – alle zeichnen gleichzeitig, Mauszeiger der anderen sichtbar, „In den Chat“ stellt die
Zeichnung als Bild in die Unterhaltung) und Verkleinern, um Tellr währenddessen weiter zu benutzen.
**Hintergrund** (Zauberstab-Knopf): weichzeichnen (leicht/stark), mitgelieferte Hintergründe oder ein eigenes Bild – die
Erkennung (MediaPipe) läuft nur im Browser, Modell und WASM liefert Tellr selbst aus. Wer den Anruf gestartet hat (bei
Meetings auch, wer es angelegt hat), kann ihn über das Auflegen-Menü **für alle beenden** – auch Gäste werden getrennt.
Direktanrufe enden nach 45 s ohne Antwort; wer nicht dabei war, sieht „Verpasster Anruf“ mit „Zurückrufen“.
Weiter im Anruf: **Hand heben**, Ansicht wählen (Auto, Galerie, Sprecher, Fokus, eigenes Bild ausblenden), in
Freigaben hineinzoomen (nur für einen selbst) und bei Anrufen aus einer Unterhaltung deren **Chat** neben dem Video,
mit Hinweisen und Zähler am Chat-Knopf. Gesichter rücken in den Videokacheln automatisch in die Mitte – das eigene
Kamerabild wird dafür im Browser ausgewertet, nur die Kopfposition geht an die anderen.

**Fernsteuerung:** Wer zusieht, kann über „Steuerung anfragen“ in der geteilten Kachel Maus und Tastatur übernehmen.
Die teilende Person bestätigt jede Anfrage („Erlauben“/„Ablehnen“) und kann jederzeit beenden – oben im Anruf oder
über die rote Leiste, die die Desktop-App solange auf dem Bildschirm zeigt. Gesteuert wird nur ein **ganzer
Bildschirm**, den jemand aus **Tellr Desktop (ab 1.4.0)** teilt; im Browser lässt sich nichts fernsteuern. Unter macOS
braucht Tellr dafür die Berechtigung *Bedienungshilfen*, unter Linux mit Wayland fragt das System zusätzlich selbst nach.
Tasten gehen als physische Taste über (gleiche Tastaturbelegung auf beiden Seiten empfohlen); Strg und Cmd werden
zwischen Mac und PC getauscht. Steuern kann immer nur eine Person; sie sieht ihren Bildschirm rot umrandet.
Fernsteuerung und Fernsteuerung durch Gäste lassen sich unter *Admin → Anrufe* einzeln schalten (Vorgabe: an bzw. aus).

**Personen und Gäste einladen** (Knopf 👤+ im Anruf):

- *Person hinzufügen* holt weitere Tellr-Benutzer in den laufenden Anruf – auch aus einer Direktnachricht, ohne dass
  sie Mitglied der Unterhaltung werden. Sie klingeln wie bei einem Anruf.
- *Gast-Link* für Personen ohne Tellr-Konto: Der Gast öffnet `https://<tellr>/join/…` im Browser, gibt seinen Namen ein
  und klopft an. Wer aus Tellr im Anruf ist, sieht „… möchte beitreten“ und lässt zu oder lehnt ab. Gäste haben Ton,
  Video, Bildschirmfreigabe und Whiteboard, aber keinen Zugriff auf Chat oder Tellr und lassen sich jederzeit entfernen.
  Der Link gilt bis zum Ende des Anrufs und lässt sich vorher widerrufen. Gäste und Gastkonten tragen im Anruf ein
  Abzeichen „Gast“ vor dem selbst gewählten Namen (unsichtbare und Steuerzeichen entfernt Tellr). Je IP-Adresse dürfen
  höchstens drei Anfragen gleichzeitig auf Einlass in denselben Anruf warten – hinter einem Reverse Proxy daher
  `TRUST_PROXY` passend setzen, sonst teilen sich alle Gäste die Adresse des Proxys.
- **Kalender:** Im Termin-Editor legt „Tellr-Anruf hinzufügen“ ein Meeting mit festem Link an und trägt ihn in
  Beschreibung (und Ort) ein – so bekommen ihn auch externe Eingeladene. Angemeldete treten über den Link direkt bei,
  Gäste klopfen an und warten, bis jemand aus Tellr im Meeting ist und sie hereinlässt.
- **Spontanmeeting** (im Chat über „Neu“ bzw. als Aktion in Seitenleiste und Befehlspalette): legt ohne Termin ein
  Meeting mit eigenem Link an, tritt sofort bei und öffnet „Personen“ zum Dazuholen bzw. Kopieren des Gast-Links.
  Spontane Meetings verfallen nach 7 Tagen von selbst.
- Gäste lassen sich unter *Admin → Anrufe* abschalten. Die Links bauen auf `PUBLIC_LINK_URL` bzw. `PUBLIC_URL` auf – die
  Variable muss die externe Adresse enthalten.

Audio und Video laufen über einen eigenen **LiveKit-Server** (Open Source, SFU – auch für größere Gruppen):

```bash
# .env: LIVEKIT_URL=http://livekit:7880, LIVEKIT_API_KEY=tellr, LIVEKIT_API_SECRET=$(openssl rand -hex 32)
docker compose --profile meet up -d
```

Die Signalisierung reicht Tellr unter `wss://<tellr>/api/meet/lk` an LiveKit durch – LiveKit braucht also keine
eigene Domain und kein Zertifikat, der Reverse Proxy muss aber **WebSockets** weiterleiten (nginx:
`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $connection_upgrade;`).
Für die Medien müssen **TCP 7881 und UDP 7882** von außen erreichbar sein. Alternativ lässt sich unter
*Admin → Anrufe* eine eigene LiveKit-Adresse für Browser eintragen. Dort auch: Verbindungstest, Bildschirmfreigabe,
Fernsteuerung (auch durch Gäste) und Whiteboard an/aus. Anrufe gibt es nur in Tellr-Unterhaltungen; Mattermost/Talk/Teams telefonieren weiter im Dienst.

**TURN (optional):** Manche Netze (Firmen, Hotels, Gäste-WLAN) lassen nur HTTPS nach außen zu – ohne TURN kommt
dort kein Ton und kein Bild durch. LiveKit bringt einen TURN-Server mit und gibt den Browsern die Zugangsdaten beim
Beitritt selbst mit; in Tellr ist dafür nichts einzustellen. Er läuft über TLS auf **Port 443 direkt auf dem Server**
und braucht eine eigene Subdomain mit Zertifikat:

1. `turn.example.com` als A/AAAA-Eintrag auf die öffentliche IP des Servers legen – bei Cloudflare **„DNS only“**
   (graue Wolke). Über den Cloudflare-Proxy oder einen `cloudflared`-Tunnel geht TURN nicht, weil beide nur HTTP und
   WebSockets durchreichen. Ein Tunnel belegt Port 443 auf dem Server aber nicht – dort ist er also für TURN frei.
2. Zertifikat von Let's Encrypt holen, ohne offenen Port 80 z. B. per DNS-01 mit einem Cloudflare-API-Token
   (Berechtigung „Zone → DNS → Bearbeiten“):
   ```bash
   apt install certbot python3-certbot-dns-cloudflare
   echo "dns_cloudflare_api_token = <token>" > /root/cloudflare.ini && chmod 600 /root/cloudflare.ini
   certbot certonly --dns-cloudflare --dns-cloudflare-credentials /root/cloudflare.ini -d turn.example.com \
     --deploy-hook "docker restart tellr-livekit"
   ```
3. In der `.env` `COMPOSE_FILE=docker-compose.yml:docker-compose.turn.yml`, `LIVEKIT_TURN_ENABLED=true` und
   `LIVEKIT_TURN_DOMAIN=turn.example.com` setzen (Zertifikate liegen anderswo: `LIVEKIT_TURN_CERT_DIR`), dann
   `docker compose --profile meet up -d`.
4. In der Firewall **TCP 443 und UDP 3478** öffnen.

**Port 443 schon belegt** (z. B. Nginx Proxy Manager, Traefik oder Caddy für andere Seiten): Ein kleiner nginx im
Stream-Modus übernimmt Port 443, liest nur den Hostnamen aus dem TLS-Handshake (ohne zu entschlüsseln) und leitet
`turn.example.com` an LiveKit, alles andere an den Reverse Proxy weiter. LiveKit nennt den Browsern immer Port 443,
lauscht selbst aber auf 5349. Port 80 bleibt beim Reverse Proxy.

1. Den Reverse Proxy von 443 auf einen internen Port verlegen, z. B. `"127.0.0.1:8443:443"` statt `"443:443"`.
2. In der `.env` zusätzlich `LIVEKIT_TURN_TLS_PORT=5349` und `LIVEKIT_TURN_PUBLISH=127.0.0.1:5349`.
3. Die Weiche starten (`network_mode: host`, z. B. als Dienst `image: nginx:1.27-alpine` mit
   `./sni.conf:/etc/nginx/nginx.conf:ro`):
   ```nginx
   events {}
   stream {
     map $ssl_preread_server_name $ziel {
       turn.example.com  127.0.0.1:5349;
       default           127.0.0.1:8443;
     }
     server {
       listen 443;
       listen [::]:443;
       ssl_preread on;
       proxy_pass $ziel;
       proxy_connect_timeout 5s;
     }
   }
   ```

Der Reverse Proxy sieht danach als Absender aller Anfragen `127.0.0.1` statt der echten Besucher-IP (Zugriffslisten
nach IP, Logs, fail2ban). Abhilfe schafft das PROXY-Protokoll (`proxy_protocol on;` in der Weiche), sofern der
Reverse Proxy es auf diesem Port annimmt. Die Weiche funktioniert, weil Browser bei `turns:` den Hostnamen mitschicken.

Steht der Server hinter einem Router mit Portweiterleitung, muss dieser Verbindungen auf die eigene öffentliche IP
zurück ins Netz leiten können (Hairpin-NAT) – der TURN-Server reicht die Medien darüber an LiveKit weiter.

**Webhook (empfohlen):** Tellr gleicht laufende Anrufe alle paar Sekunden mit LiveKit ab und wirft dabei Personen
hinaus, die nicht (mehr) dazugehören (aus der Gruppe entfernt, gesperrt, entfernte Gäste). LiveKit gibt verbundenen
Teilnehmern aber selbst frische Tokens aus – wer hinausgeworfen wurde, könnte sich damit bis zum nächsten Abgleich
erneut einwählen (Tellr gleicht solche Anrufe dann im Sekundentakt ab). Mit dem Webhook meldet LiveKit jeden Beitritt
sofort, und Tellr entfernt Unberechtigte umgehend. In der LiveKit-Konfiguration (`livekit.yaml` bzw. `LIVEKIT_CONFIG`
im Docker-Stack) ergänzen:

```yaml
webhook:
  api_key: tellr                # derselbe Schlüssel wie unter keys: bzw. LIVEKIT_API_KEY
  urls:
    - https://tellr.example.com/api/meet/livekit/webhook   # im selben Docker-Netz: http://tellr:8080/api/meet/livekit/webhook
```

Tellr prüft die Signatur (JWT mit dem API-Secret, SHA-256 des Inhalts) und nimmt nur `application/webhook+json` an.

**Räume nur durch Tellr (empfohlen):** Tellr legt den LiveKit-Raum vor jedem Beitritt selbst an (`CreateRoom`) und
schließt ihn am Ende des Anrufs. Mit `room.auto_create: false` lässt LiveKit niemanden mehr in einen Raum, den Tellr
nicht angelegt hat – wer nach dem Ende (oder nach dem Entfernen) noch ein von LiveKit erneuertes Token hat, kann den
Raum damit nicht neu eröffnen. Im Docker-Stack ist das voreingestellt; in einer eigenen `livekit.yaml` ergänzen:

```yaml
room:
  auto_create: false
```

Unabhängig davon räumt Tellr auf: Laufende Anrufe kennt Tellr nur im Speicher. Räume mit dem Präfix `tellr-`,
zu denen kein Anruf läuft (nach einem Neustart von Tellr oder von LiveKit neu angelegt), schließt Tellr beim
Abgleich jede Minute (erstmals 20 s nach dem Start – ein Neustart beendet also laufende Anrufe) und – mit Webhook –
sofort beim Anlegen bzw. ersten Beitritt. Ein LiveKit-Server gehört deshalb zu genau **einer** Tellr-Instanz.

**Begrenzungen:** Die Weiterleitung unter `/api/meet/lk` prüft das LiveKit-Token vorab (Signatur, Ablauf, Tellr-Raum).
Verbindungen **ohne** gültiges Token sind je Client-Adresse (IPv6: je /64-Netz) auf 20 gleichzeitige begrenzt
(`LIVEKIT_PROXY_MAX_PER_IP`), Verbindungen **mit** gültigem Token großzügig auf 500 je Adresse
(`LIVEKIT_PROXY_MAX_PER_IP_VALID`) und 5 je Teilnehmer – Teilnehmende hinter einer gemeinsamen IP (Büro-NAT) bzw.
einem Reverse Proxy ohne passendes `TRUST_PROXY` sperren sich so nicht gegenseitig aus (`0` = keine Grenze). Der Aufbau
zu LiveKit bricht nach 10 s ab; `/api/meet/lk/rtc/validate` ist je Adresse auf 60 Abrufe pro Minute begrenzt.
Anklopfen: höchstens 20 Wartende je Anruf/Meeting, davon 10 je Adresse (IPv6 je /64), und 60 neue Anfragen pro Minute
je Anruf/Meeting. Starten bzw. Beitreten ist je Benutzer auf 20 pro Minute begrenzt; erneutes Klingeln derselben
Person in derselben Unterhaltung höchstens alle 30 s (ein Anruf innerhalb dieser Zeit startet ohne Klingeln und
ohne „verpasst“). Meetings: höchstens 20 neue pro Minute und 500 je Benutzer.

### Aufzeichnung & Spracherkennung (optional)

Anrufe in Unterhaltungen lassen sich über einen zusätzlichen **LiveKit-Egress**-Dienst aufzeichnen – Bild und Ton als
MP4 oder nur Ton als OGG:

1. In der `.env` `LIVEKIT_EGRESS_ENABLED=true` und `LIVEKIT_REDIS_ADDRESS=redis:6379` setzen und
   `COMPOSE_FILE=docker-compose.yml:docker-compose.egress.yml` eintragen (mit TURN zusätzlich `:docker-compose.turn.yml`),
   dann `docker compose --profile meet up -d`. Das startet Redis (nur intern) und Egress (`livekit/egress`,
   Headless-Chrome, etwa 2–4 Kerne je Videoaufnahme). Die Dateien landen im Volume `tellr-recordings`.
2. Unter *Admin → Anrufe → Aufzeichnung* die Aufnahmen erlauben und die Aufbewahrung festlegen (Tage, `0` = nie;
   Vorgabe 30). Der LiveKit-Webhook aus `docker-compose.yml` macht Aufnahmen sofort nach dem Ende abspielbar.
3. Aufnehmen können, wer den Anruf gestartet hat, und Gruppen-Admins. **Alle Teilnehmenden – auch Gäste – sehen
   „Aufnahme läuft“.** Die Aufnahme erscheint danach als Karte mit Player und Download in der Unterhaltung; abrufen
   können sie nur Mitglieder der Unterhaltung.

**Spracherkennung:** Ein OpenAI-kompatibler Server für `/v1/audio/transcriptions`, z. B. Speaches
(`ghcr.io/speaches-ai/speaches:latest-cpu`, Port 8000, im selben Docker-Netz). Unter *Admin → Dienste & Anmeldung →
Spracherkennung* URL (`http://speaches:8000`), Modell (z. B. `Systran/faster-whisper-small`), optional API-Schlüssel,
Sprache und Höchstgröße eintragen – oder per `TRANSCRIBE_URL`, `TRANSCRIBE_MODEL`, `TRANSCRIBE_API_KEY`,
`TRANSCRIBE_LANGUAGE`, `TRANSCRIBE_MAX_MB`. Dann lassen sich Sprachnachrichten und Audio-Anhänge im Chat sowie
Aufnahmen transkribieren; an Aufnahmen erstellt der KI-Assistent zusätzlich Zusammenfassung und Aufgabenliste. Die
eingetragene Adresse darf intern liegen – freigegeben wird nur genau dieser Host und Port.

**Mit Ollama:** Als Anbieter „Ollama“ wählen (`TRANSCRIBE_PROVIDER=ollama`), die Ollama-Adresse eintragen (leer = die
des KI-Assistenten) und ein Modell mit Audio-Eingang, das vorher per `ollama pull` geladen wurde – „Verbindung testen“
schlägt passende Modelle vor. Ollama nimmt laut Dokumentation nur WAV an; Tellr wandelt Sprachnachrichten und
Aufnahmen deshalb vorher mit **ffmpeg** um. Das Tellr-Image enthält ffmpeg nicht – bei Bedarf ein eigenes Image bauen:

```dockerfile
# bzw. das Image aus der eigenen docker-compose.yml
FROM ghcr.io/man-in-black/tellr:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER node
```

Ohne Docker genügt ffmpeg im `PATH` (oder `TRANSCRIBE_FFMPEG=/pfad/zu/ffmpeg`).

## Office-Editor

Office-Dateien (DOCX, XLSX, PPTX, ODT, ODS, ODP u. a.) aus den verbundenen Cloud-Speichern lassen sich mit
**Collabora Online** direkt in Tellr bearbeiten: In der Dateiansicht „Bearbeiten“ (oder Doppelklick) öffnet den
Editor, **„Gemeinsam bearbeiten“** gibt das Dokument Personen der eigenen Organisation frei. Sie bekommen eine
Benachrichtigung und arbeiten in derselben Sitzung mit (Cursor, Änderungen in Echtzeit). Gespeichert wird automatisch
zurück in den Speicher dessen, der das Dokument geöffnet hat – die anderen bekommen keinen Zugriff auf diesen Speicher.
Freigaben an Personen und Unterhaltungen lassen sich dort auch wieder entfernen; wer danach keinen Zugriff mehr hat, dessen
Editor schließt sich. Wird der Besitzer gesperrt, ruht das Dokument für alle.

Technisch ist Tellr der **WOPI-Host**: Collabora holt die Datei über `/api/office/wopi/…` mit einem kurzlebigen,
signierten Token (an Person und Dokument gebunden, Berechtigung wird bei jedem Aufruf neu geprüft) und schreibt sie dort
zurück. Hat jemand die Datei in der Zwischenzeit außerhalb von Tellr geändert, fragt der Editor vor dem Überschreiben nach.

**Mail-Anhänge ansehen:** Office-Anhänge öffnet „Vorschau“ am Anhang direkt im Editor – nur zum Lesen, ohne Download und
ohne Kopie im Cloud-Speicher. Collabora holt den Anhang dafür über `/api/office/wopi/views/…` frisch aus dem Postfach.
Anhänge entschlüsselter Nachrichten (S/MIME, PGP) gehen nicht an Collabora und lassen sich nur herunterladen.

**Einrichten mit Docker:** `COLLABORA_URL=https://office.example.com` und `COLLABORA_DOMAIN=office.example.com` in die
`.env`, die Subdomain im Reverse Proxy (mit WebSockets) auf `127.0.0.1:9980` leiten und starten:

```bash
docker compose -f docker-compose.yml -f docker-compose.office.yml up -d
```

Danach unter *Admin → Dienste & Anmeldung → Office-Editor* „Verbindung testen“. Ohne die Compose-Datei genügen
`COLLABORA_URL` (Browser-Adresse), optional `COLLABORA_INTERNAL_URL` (wie Tellr Collabora erreicht) und
`OFFICE_WOPI_URL` (wie Collabora Tellr erreicht, Vorgabe `PUBLIC_URL`) – diese Adresse muss in Collabora als
`aliasgroup1` erlaubt sein. Weicht sie von `PUBLIC_URL` ab (interne Adresse), braucht Collabora zusätzlich
`--o:net.frame_ancestors=<PUBLIC_URL>` – sonst verbietet es das Einbetten in Tellr und der Editor bleibt weiß.

Grenzen: Native **Google-Dokumente** (Docs, Sheets, Slides) sind keine Dateien und bleiben bei Google („Im Browser
öffnen“). Wer dieselbe Datei über ein *eigenes* Konto öffnet (z. B. eine geteilte Nextcloud-Datei), landet in einer
eigenen Sitzung – gemeinsames Bearbeiten läuft über „Gemeinsam bearbeiten“. Die freie Version CODE blendet ab etwa
20 gleichzeitig offenen Dokumenten einen Hinweis ein.

## Team-Posteingang

Gemeinsame Postfächer – etwa ein freigegebenes Microsoft-Postfach oder dasselbe IMAP-Postfach bei mehreren
Benutzern – lassen sich im Team bearbeiten. Unter *Admin → Team-Postfächer* (Super-Admin oder Rolle mit
„Team-Postfächer verwalten“) wird ein Postfach mit seiner Adresse angelegt und Mitglieder aus Benutzern und Gruppen
zugeordnet. Den Teamzustand sehen nur Mitglieder, die das Postfach auch selbst eingebunden haben.

In der Leseansicht zeigt ein Banner Zuständige, Status, interne Kommentare (mit @-Erwähnung) und den Verlauf;
„Übernehmen“ weist die Mail sich selbst zu. Die Mailliste zeigt Zuständige und Status und filtert nach „Mir
zugewiesen“, „Nicht zugewiesen“, „Offen“ und „Erledigt“; eine Übersicht liegt unter `/teaminbox`. Wer eine Mail gerade
ansieht oder beantwortet, sehen die anderen live. Optional setzt eine Antwort den Status automatisch auf „wartet“ oder
„erledigt“. Zugeordnet wird über die Message-ID der Mail, damit derselbe Zustand bei allen ankommt. Erledigte Einträge
ohne Änderung werden nach `TEAMINBOX_RETENTION_DAYS` (Vorgabe 365) entfernt.

## Terminbuchung

Unter *Einstellungen → Terminbuchung* legt jeder Buchungsseiten an: Titel, Dauer(n), Ort (Tellr-Anruf mit eigenem
Link, Teams/Google Meet, Telefon oder vor Ort), wöchentliche Verfügbarkeit, Puffer, Mindestvorlauf, maximale Tage im
Voraus und Buchungen pro Tag, zu prüfende Kalender und den Zielkalender sowie eigene Fragen. Die Seite ist unter
`<PUBLIC_URL>/book/<name>-<zufall>` (bzw. `PUBLIC_LINK_URL`) ohne Anmeldung erreichbar. Freie Zeiten ergeben sich aus der Verfügbarkeit minus
belegter Zeiten – Details fremder Termine gehen nie nach außen. Eine Buchung landet sofort im Kalender: bei
Microsoft/Google mit Einladung durch den Anbieter, sonst mit Bestätigungsmail samt `.ics`; der Besucher bekommt einen
Storno-Link. Öffentliche Aufrufe sind je Netz streng begrenzt. Abschalten für alle: *Admin → Richtlinien*.

## Server-Sicherung

Unter *Admin → Sicherung* (nur Super-Admins) sichert Tellr die ganze Installation – Datenbank (konsistenter Abzug),
Uploads, Chat-Dateien, Aufnahmen und den Schlüssel `app-secret.key` – nach Zeitplan (täglich/wöchentlich) oder auf
Knopfdruck. Jede Sicherung ist mit einer **Passphrase** verschlüsselt (scrypt + AES-256-GCM in Blöcken); ohne sie lässt
sich nichts wiederherstellen. Ziele: lokales Verzeichnis (`BACKUP_DIR`, sonst `DATA_DIR/backups` – besser ein anderer
Datenträger), WebDAV (z. B. Nextcloud) oder S3-kompatibler Speicher (AWS, MinIO; Pfad-Stil wählbar), jeweils mit
Verbindungstest. Die letzten *N* Sicherungen bleiben erhalten; Fehlschläge melden sich per Web Push an alle
Super-Admins und stehen im Audit-Log. Ist `APP_SECRET` per Umgebung gesetzt, ist er nicht Teil der Sicherung.

**Wiederherstellen** (offline, mit dem mitgelieferten Skript):

```bash
docker compose stop tellr
# entpackt nach ./restore/data (muss für UID 1000 beschreibbar sein), fragt nach der Passphrase und prüft zuerst die ganze Datei
docker compose run --rm --no-deps -v "$PWD/restore:/restore" tellr node server/scripts/restore-backup.mjs /restore/tellr-backup-….tar.gz.enc /restore/data
```

Danach `restore/data` als `/data` einbinden (Bind-Mount statt Volume `tellr-data`) und Tellr starten. Direkt ins
bestehende Volume: zuerst leeren (`docker compose run --rm --no-deps --entrypoint sh tellr -c 'rm -rf /data/* /data/.[!.]*'`),
dann mit Ziel `/data` und `--force` entpacken. War `APP_SECRET` per Umgebung gesetzt: denselben Wert wieder setzen.
Weitere Optionen: `--verify` (nur prüfen), `--list` (Inhalt), `--passphrase-file`, `TELLR_BACKUP_PASSPHRASE`; ohne Docker
`node server/scripts/restore-backup.mjs <datei> <zielverzeichnis>`.

## Suche

Tellr liest alle Mail-Konten im Hintergrund in einen lokalen **Meilisearch**-Index ein (läuft im
Docker-Stack mit). Das passiert in zwei Stufen: Zuerst werden Kopfdaten übernommen – ein Postfach ist
damit nach Sekunden durchsuchbar –, danach werden Nachrichtentexte und Anhangnamen nachgeladen
(bei IMAP gebündelt). Neue Mails, Verschieben, Löschen und Flags werden laufend übernommen; alle
12 Stunden findet ein Abgleich statt (auch für Änderungen aus anderen Mailprogrammen).

- Kontoübergreifende Suche **beim Tippen**, Treffer typischerweise in 1–10 ms, sortiert nach Relevanz
  (Betreff/Absender vor Text) und Datum
- **Filter** neben dem Suchfeld: Absender, Empfänger, Betreff, Zeitraum, Ordner, Art/Name des Anhangs, Größe,
  Status und Wichtigkeit – aktive Filter stehen als entfernbare Marken unter dem Suchfeld
- Dieselben Filter als Suchbefehle: `from:anna` `to:bob@firma.de` `subject:rechnung` `has:attachment` `type:pdf`
  `filename:angebot` `is:unread` `is:flagged` `importance:high` `in:sent` `after:2026-01-01` `before:31.12.2025`
  `on:gestern` `newer:7d` `older:1y` `larger:5mb` `smaller:100kb` `"exakte phrase"`; ein `-` davor schließt aus
  (`-from:shop.de`, `-newsletter`)
- Strg/⌘+K zeigt passende Mails direkt in der Befehlspalette
- Konten, die (noch) nicht indiziert sind, werden weiterhin live beim Anbieter durchsucht
- Verschlüsselte S/MIME-Inhalte werden bewusst nicht im Klartext indiziert
- Steuerung: *Admin → Dienste & Anmeldung → Suchindex* (URL, Zeitraum, Volltext ja/nein, Neuaufbau),
  Benutzer sehen den Fortschritt unter *Einstellungen → Suche* und können Konten ausschließen

## Benachrichtigungen

- Offene Tabs erhalten neue Mails und Terminerinnerungen in Echtzeit (Server-Sent Events) und zeigen
  Desktop-Benachrichtigungen.
- **Web Push** (*Einstellungen → Benachrichtigungen*, pro Gerät) benachrichtigt auch bei geschlossenem Tab
  bzw. geschlossener App – auf Android z. B. in der Benachrichtigungsleiste. Jedes abonnierte Gerät
  bekommt den Push, auch wenn Tellr anderswo offen ist; angezeigt wird er nur, wenn auf dem Gerät
  gerade kein Tellr-Fenster sichtbar ist. Erfordert HTTPS und ausgehenden Zugriff des Servers auf die
  Push-Dienste der Browser (Chrome: `fcm.googleapis.com`, Firefox: `*.push.services.mozilla.com`).
  VAPID-Schlüssel werden automatisch erzeugt.
- IMAP-Konten nutzen IDLE (sofort), andere Konten werden im Intervall `POLL_INTERVAL` abgefragt.

## Desktop-App

[Tellr Desktop](https://github.com/Man-in-Black/tellr-desktop) ist eine schlanke Hülle (Electron) um die
Tellr-Oberfläche für Linux, Windows und macOS: eigenes Fenster, Symbol im Infobereich mit Hinweis auf neue
Nachrichten, Autostart und mailto:-Links aus dem System. Links auf andere Seiten öffnen im Standardbrowser des
Systems – Chromium-Browser nehmen dafür das zuletzt aktive Profil, anders als eine installierte PWA, die immer
ihr eigenes Profil verwendet. Alternativ öffnen sie in einer **Sandbox** (eigenes Fenster der App mit flüchtiger
Sitzung, ohne Cookies, Anmeldungen und Downloads, mit Knopf „Im Browser öffnen“) oder Tellr fragt jedes Mal nach –
einstellbar unter *Einstellungen → Allgemein*, Vorgabe unter *Admin → Richtlinien*.
Die App lädt die Oberfläche vom Server; neue Tellr-Funktionen brauchen also kein
App-Update. Web Push entfällt dort, Benachrichtigungen kommen, solange die App läuft.
Pakete für alle Systeme gibt es unter [Releases](https://github.com/Man-in-Black/tellr-desktop/releases/latest).

---

## Architektur

```
┌──────────── Browser (React, Vite, TipTap, FullCalendar) ────────────┐
│ Web-Module: mail · calendar · contacts · tasks · files · archive    │
│   settings · profile · admin · ai · triage · smime · meetings        │
│   notifications · mailcow · chat                                     │
└──────────────── REST /api · SSE /api/events · Web Push ─────────────┘
┌──────────────────────── Server (Node 24, Fastify) ──────────────────┐
│ Kern: Auth/Sessions · Konten · Mail-Service (Undo/Später) · Hooks    │
│       gemeinsamer Posteingang · aggregierte Kalender/Kontakte/…      │
│ Server-Module ─┬─ microsoft (Graph)   ─┬─ google (Gmail/…)           │
│                ├─ imap (IMAP/SMTP)     ├─ dav (CalDAV/CardDAV/NC)    │
│                ├─ smime (OpenSSL)      ├─ ai (Ollama/OpenAI-kompat.) │
│                ├─ notifications (Polling/IDLE, Web Push, Reminder)   │
│                ├─ mailcow (API + IMAP/SOGo)                          │
│                ├─ mailarchiver (Archiv-Suche)                        │
│                ├─ search (Meilisearch-Volltextindex)                 │
│                ├─ chat (Team-Chat, Dateien unter /data/chat-files)   │
│                └─ triage (KI-Priorität/Kategorie für neue Mails)     │
│ Kern: Benutzer/Rollen · 2FA (TOTP) · API-Tokens · Webhooks · Audit   │
│ SQLite (verschlüsselte Secrets, AES-256-GCM)                         │
└──────────────────────────────────────────────────────────────────────┘
```

```
shared/   gemeinsame TypeScript-Typen (API-Verträge)
server/   Fastify-Backend   – src/core (Kern), src/routes, src/modules/<modul>
web/      React-Frontend    – src/features/<modul>, src/components, src/lib
docs/     MODULES.md – eigene Module/Provider entwickeln
```

Jeder Anbieter implementiert nur die Provider-Interfaces (`server/src/core/providers.ts`);
gemeinsamer Posteingang, Suche, Benachrichtigungen, S/MIME usw. funktionieren damit automatisch.
**Eigene Erweiterungen: siehe [docs/MODULES.md](docs/MODULES.md).**

### Sicherheit

- Zugangsdaten/Tokens/S/MIME-Schlüssel AES-256-GCM-verschlüsselt (Schlüssel aus `APP_SECRET`)
- Passwörter mit scrypt, Sitzungen als signierte HttpOnly-Cookies (SameSite=Lax), CSRF-Header-Pflicht
- 2FA per TOTP mit Replay-Schutz, gehashte Wiederherstellungscodes; API-Tokens nur als SHA-256-Hash gespeichert
- Token-Zugriffe können weder Passwort/2FA noch Tokens verwalten (nur per Browser-Sitzung)
- Mail-HTML wird mit DOMPurify bereinigt und in einem Sandbox-iframe ohne Skripte mit eigener CSP angezeigt;
  externe Bilder/Tracking-Pixel standardmäßig blockiert
- Anhänge werden nur für unkritische Typen inline ausgeliefert (`nosniff`, CSP-Sandbox)
- Login-Rate-Limit je IP und je E-Mail-Adresse; Kontosperre nach 10 Fehlversuchen (Passwort oder 2FA) in 15 Minuten,
  mit wachsender Wartezeit (1 Minute, dann doppelt so lang, höchstens 1 Stunde); Erfolg setzt den Zähler zurück
- Keine Aussperrung durch Fremde (OWASP „Device Cookies“): Nach erfolgreicher Anmeldung bekommt der Browser ein
  signiertes Geräte-Cookie; Anmeldungen von so bekannten Geräten zählen nur auf das Gerät, nicht auf das Konto oder die
  E-Mail-Adresse. Die Administration kann eine Sperre im Benutzermenü aufheben („Anmeldesperre aufheben“)
- Passwort-/2FA-Prüfungen in der Sitzung (Passwort/E-Mail ändern, 2FA abschalten – verlangt zusätzlich einen Code –,
  Wiederherstellungscodes) sind je Konto und je IP begrenzt
- Sitzungs-IDs nur als SHA-256-Hash gespeichert; Abmelden, Sperren oder Widerruf beenden auch offene Echtzeit-Verbindungen
- 2FA einrichten und API-Tokens anlegen verlangen das aktuelle Passwort (außer in SSO-Sitzungen verknüpfter Konten) –
  eine übernommene Sitzung reicht nicht, um sich dauerhaft festzusetzen
- 2FA aktivieren beendet alle anderen Sitzungen; Passwort-Reset durch die Administration widerruft auch die API-Tokens,
  die eigene Passwortänderung auf Wunsch ebenfalls (Standard)
- SSO-Verknüpfung per E-Mail nur für Adressen, die die Administration gesetzt oder ausdrücklich bestätigt hat (nicht
  nach Selbstregistrierung, Gast-Beitritt oder Änderung im Profil)
- Geänderte Dienst-Adressen (KI, Suchindex, SSO-Issuer) übernehmen gespeicherte Geheimnisse nicht – sie müssen neu
  eingegeben werden; das Geheimnis aus der `.env` geht nur an die Adresse aus der `.env`
- Offene Uploads je Benutzer begrenzt (500 MB, Gäste 100 MB; mindestens `UPLOAD_MAX_MB`), Upload-Route 60/min je IP
- Chat-Anhänge je Benutzer begrenzt (`CHAT_FILE_QUOTA_MB`, Standard 5120 MB, Gäste ein Zehntel; 0 = unbegrenzt), Versand nur mit mindestens 512 MB freiem Speicher
- Sicherheits-Header (CSP, `nosniff`, `frame-ancestors`/`X-Frame-Options`, HSTS bei HTTPS, `no-store` für die API)
- OAuth mit PKCE und State

---

## Entwicklung

Voraussetzung: Node.js ≥ 22.12

```bash
npm install
npm run dev:server   # API auf :8080 (tsx watch)
npm run dev:web      # Vite auf :5173 mit Proxy auf :8080
npm run typecheck
npm run build        # web/dist + server/dist
```

Für OAuth in der Entwicklung `PUBLIC_URL=http://localhost:8080` setzen und die Redirect-URI
`http://localhost:8080/api/oauth/callback` registrieren (der Callback läuft über den API-Server).

---

## Konfiguration

Alle Variablen mit Erklärung: [`.env.example`](.env.example). Die wichtigsten:

| Variable | Bedeutung |
|---|---|
| `PUBLIC_URL` | Externe URL (OAuth-Redirects, sichere Cookies) |
| `PUBLIC_LINK_URL` | Optional: [eigene Adresse für Externe](#eigene-adresse-für-externe-optional) (sichere Links, Terminbuchung, Gäste) |
| `APP_SECRET` | Schlüssel für Sitzungen & Verschlüsselung (sonst automatisch erzeugt) |
| `MS_CLIENT_ID` / `MS_CLIENT_SECRET` / `MS_TENANT` | Microsoft 365 (Vorgabe, auch im Admin-Bereich einstellbar) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google (Vorgabe, auch im Admin-Bereich einstellbar) |
| `GOOGLE_PLACES_API_KEY` | Optional: Ortssuche im Termin-Dialog über die Google Places API (New), auch im Admin-Bereich einstellbar |
| `PLACES_OSM_ENABLED` / `PHOTON_URL` | Ortssuche ohne Google-Schlüssel über OpenStreetMap (Photon, Standard `https://photon.komoot.io`, an), auch im Admin-Bereich einstellbar |
| `AI_BACKEND` / `AI_BASE_URL` / `AI_MODEL` | KI-Assistent (Vorgabe, auch im Admin-Bereich einstellbar) |
| `AI_TRIAGE_CONCURRENCY` / `AI_TRIAGE_RETENTION_DAYS` | KI-Triage: gleichzeitige Einordnungen (Standard 1), Aufbewahrung in Tagen (Standard 180) |
| `TELLR_MODULES` / `TELLR_DISABLED_MODULES` | Module ein-/ausschalten (haben Vorrang vor *Admin → Module*) |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | Anrufe im Chat über LiveKit (Vorgabe, auch unter *Admin → Anrufe*); `LIVEKIT_PUBLIC_URL` optional; `LIVEKIT_TURN_ENABLED` / `LIVEKIT_TURN_DOMAIN` / `LIVEKIT_TURN_CERT_DIR` / `LIVEKIT_TURN_TLS_PORT` / `LIVEKIT_TURN_PUBLISH` = eingebauter TURN-Server (mit `docker-compose.turn.yml`); `LIVEKIT_PROXY_MAX_PER_IP` / `LIVEKIT_PROXY_MAX_PER_IP_VALID` = gleichzeitige Signalisierungs-Verbindungen je Client-Adresse ohne bzw. mit gültigem Token (Vorgabe 20 bzw. 500, `0` = unbegrenzt) |
| `LIVEKIT_EGRESS_ENABLED` / `LIVEKIT_REDIS_ADDRESS` | Aufzeichnung von Anrufen (mit `docker-compose.egress.yml`); `MEET_RECORDINGS_DIR`, `MEET_RECORDING_RETENTION_DAYS` (Vorgabe 30), `MEET_RECORDING_MAX_HOURS` (Vorgabe 4) |
| `TRANSCRIBE_URL` / `TRANSCRIBE_MODEL` / `TRANSCRIBE_API_KEY` | Spracherkennung über eine OpenAI-kompatible Schnittstelle (auch im Admin-Bereich); `TRANSCRIBE_PROVIDER` (`openai`/`ollama`), `TRANSCRIBE_LANGUAGE`, `TRANSCRIBE_MAX_MB`, `TRANSCRIBE_CONCURRENCY`, `TRANSCRIBE_FFMPEG` |
| `COLLABORA_URL` / `COLLABORA_INTERNAL_URL` / `OFFICE_WOPI_URL` | Office-Editor mit Collabora Online (auch im Admin-Bereich; mit `docker-compose.office.yml`); `OFFICE_ENABLED` |
| `BACKUP_DIR` | Ziel der lokalen Server-Sicherung (Vorgabe `DATA_DIR/backups`) |
| `TEAMINBOX_RETENTION_DAYS` | Team-Posteingang: erledigte Einträge ohne Änderung nach so vielen Tagen entfernen (Vorgabe 365) |
| `CHAT_BRIDGES` | `false` schaltet die Anbindung von Mattermost/Nextcloud Talk/Teams im Chat ab |
| `GATEWAY_PORT` / `GATEWAY_SUBNET` / `GATEWAY_PROXY_HOPS` | Gateway für Externe (mit `docker-compose.extern.yml`): Port auf dem Host (Vorgabe 8081), internes Netz (Vorgabe `172.30.255.0/29`), Anzahl Proxys davor (Vorgabe 1) |
| `TRUST_PROXY` | Vertrauenswürdige Reverse Proxys (leer = nur Loopback, `false` = keine, Zahl = Hops, oder Proxy-IPs/CIDR, z. B. Docker-Gateway `172.18.0.1`), siehe oben |
| `ALLOW_REGISTRATION` | Selbstregistrierung erlauben |

---

## Ideen für weitere Module

Dank Modul-System gut nachrüstbar:

- **Labels/Kategorien** in der UI
- **JMAP**-Provider (Fastmail, Stalwart), **Exchange EWS** für On-Premises
- **Einladungen (ICS) direkt aus der Mail annehmen** für IMAP-Konten
- Aufgaben/Termine aus Mails automatisch extrahieren (analog zur KI-Triage)
- **OIDC/SSO-Login** für Tellr selbst, **Passkeys/WebAuthn** als zweiter Faktor
- **Volltextsuche-Index** (lokaler Cache), Offline-Modus
- **Freigaben** von Kalendern/Postfächern zwischen Tellr-Benutzern

## Mitwirkende

- **Sascha Jelinek** ([@Man-in-Black](https://github.com/Man-in-Black))

## Lizenz

Tellr ist freie Software unter der **GNU Affero General Public License v3.0 oder neuer** (AGPL-3.0-or-later) – siehe [LICENSE](LICENSE).
Wer Tellr verändert und anderen über das Netzwerk bereitstellt (z. B. als gehosteten Dienst), muss ihnen den Quelltext der geänderten Fassung zugänglich machen.
