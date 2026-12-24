# Integrationen: mailcow, Mail-Archiver, Paperless-ngx, BookStack, 3CX, Mattermost, Nextcloud Talk & Teams

## mailcow

Tellr spricht die [mailcow](https://mailcow.email)-API an und bietet:

| Wer | Funktion |
|---|---|
| **Admin** (*Admin → mailcow*) | Instanz verbinden & testen, Serverstatus (Version, Container, Speicher), Postfächer anlegen/ändern/löschen inkl. Kontingent, Domains, Aliasse, Quarantäne, Sync-Jobs, Verknüpfungen Benutzer ↔ Postfach |
| **Admin** (*Postfach anlegen*) | Provisionierung in einem Schritt: Postfach in mailcow + Tellr-Benutzer (neu oder vorhanden) + fertig eingerichtetes Konto |
| **Benutzer** (*Einstellungen → Mein Postfach*) | Kontingent, Aliasse, Wegwerf-Adressen (zeitlich begrenzte Aliasse), App-Passwörter, eigene Quarantäne, Postfach-Passwort ändern |
| **Kontotyp „mailcow“** | Ein Formular: E-Mail (IMAP 993/SSL, SMTP 587/STARTTLS) **und** Kalender, Aufgaben & Kontakte über SOGo |

### Einrichtung

1. In mailcow: **System → Konfiguration → Zugang → API**
   - Einen **Lese-/Schreib-Schlüssel** (read-write) erzeugen und aktivieren.
   - Unter *Erlaubte IPs* die IP-Adresse freigeben, mit der Tellr auf mailcow zugreift
     (bei Docker: die ausgehende IP des Hosts).
2. In Tellr: **Admin → mailcow → Instanz verbinden** – Adresse der mailcow-Oberfläche
   (z. B. `https://mail.example.com`) und API-Schlüssel eintragen. Der Schlüssel wird verschlüsselt gespeichert.

   Alternativ per Umgebung vorbelegen (wird beim ersten Start übernommen):

   ```env
   MAILCOW_URL=https://mail.example.com
   MAILCOW_API_KEY=XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX
   MAILCOW_NAME=Produktion
   ```

3. Der Hostname der Instanz wird für **IMAP/SMTP** und **SOGo** verwendet:
   - CalDAV/CardDAV: `https://<host>/SOGo/dav/` (Benutzername = E-Mail-Adresse)
   - Ist SOGo für ein Postfach deaktiviert, richtet Tellr nur E-Mail ein.
4. Mehrere Instanzen sind möglich. Jede lässt sich **allen Benutzern** (ohne Gäste, Vorgabe), einzelnen **Benutzern**
   oder **Gruppen** zuweisen (*Instanz bearbeiten → Zuweisung*): Nur zugewiesene Benutzer sehen den Server beim
   Kontotyp „mailcow“, und nur dort wird ihr eigenes Postfach automatisch verknüpft. Vom Admin angelegte Verknüpfungen
   und Provisionierungen gelten unabhängig davon. Instanzen aus älteren Versionen bleiben für alle sichtbar.

### Self-Service & Sicherheit

- Ein Benutzer erhält Self-Service nur für **verknüpfte** Postfächer. Verknüpfungen entstehen
  - automatisch beim Einrichten eines `mailcow`- oder `imap`-Kontos auf dem Host einer bekannten, dem Benutzer
    zugewiesenen Instanz
    (der erfolgreiche IMAP-Login beweist den Besitz),
  - bei der Provisionierung,
  - manuell durch den Admin (*Verknüpfungen*).
- Beim manuellen Verknüpfen kann der Admin das Postfach zusätzlich **unter „Mails“ einrichten**
  (Häkchen beim Verknüpfen oder *Einrichten* bei einer bestehenden Verknüpfung). Tellr legt dafür in
  mailcow ein App-Passwort „Tellr (E-Mail des Benutzers)“ mit IMAP-, SMTP- und DAV-Zugriff an, prüft den Login und
  richtet damit ein `mailcow`-Konto ein – das Postfach-Passwort wird nicht benötigt und das App-Passwort nur
  verschlüsselt gespeichert. Der Benutzer kann damit alle E-Mails lesen und als dieses Postfach senden.
  - Löst der Admin die Verknüpfung, werden Konto und App-Passwort entfernt; die E-Mails bleiben im Postfach.
  - Löscht der Benutzer das Konto selbst, löscht Tellr das App-Passwort in mailcow ebenfalls.
  - Unter *Mein Postfach* lässt sich dieses App-Passwort nicht löschen (stattdessen das Konto entfernen);
    beim Ändern des Postfach-Passworts bleibt es gültig.
  - Hat der Benutzer für das Postfach schon ein eigenes Konto, legt Tellr kein zweites an.
- Das Ändern des Postfach-Passworts erfordert das Tellr-Passwort; die gespeicherten Zugangsdaten
  der eigenen Tellr-Konten werden automatisch angepasst.
- App-Passwörter werden in Tellr erzeugt und **nur einmal** angezeigt, nicht gespeichert.
- Alle Admin-Aktionen landen im Audit-Log.

## Mehrere Instanzen (Mail-Archiver, Paperless, BookStack, Zammad, Checkmk)

- Die Administration (bzw. eine Rolle mit „Anbindung einrichten“) legt beliebig viele Instanzen an und weist sie
  **allen Benutzern** (ohne Gäste), einzelnen **Benutzern** oder **Gruppen** zu. Delegierte Verwalter sehen und ändern
  nur Zuweisungen ihres Mandanten.
- Jeder Benutzer hinterlegt **je Instanz** seinen persönlichen Zugang – es gelten immer seine Rechte im Dienst.
  Zusätzlich kann er **eigene Instanzen** verbinden, die nur er sieht (Abruf mit SSRF-Schutz, keine internen Ziele).
- Zugangsdaten gehen nur an die Adresse, für die sie eingegeben wurden: Ändert die Administration die Adresse einer
  Instanz, müssen die Benutzer ihren Zugang neu eingeben.
- Sind mehrere Instanzen eingerichtet, wählt man sie in den Bereichen (Paperless, Archiv, Wiki, Zammad) und Dialogen aus
  (Checkmk: alle Sites gleichzeitig);
  Zeitstrahl und KI-Wissensquelle fragen alle eingerichteten Instanzen ab.
- Bestand aus Versionen vor den Instanzen: Die bisherige Adresse wird zur Instanz „Standard“ für alle, gespeicherte
  Zugänge bleiben erhalten; Zugänge mit eigener Adresse werden zur eigenen Instanz des Benutzers.

## Mail-Archiver

Anbindung an [Mail-Archiver](https://github.com/s1t5/mail-archiver) über dessen **lesende REST-API**:
Archiv durchsuchen (Volltext, `subject:`/`from:`-Syntax, Zeitraum, Konto, Ordner, Richtung),
Nachrichten sicher anzeigen (bereinigtes HTML, externe Bilder blockiert), Anhänge laden,
als `.eml` herunterladen, **antworten** und **weiterleiten** (als `.eml`-Anhang) direkt aus Tellr.

### Einrichtung

1. Im Mail-Archiver die API aktivieren (`appsettings.json` bzw. Umgebung):

   ```env
   Api__Enabled=true
   # optional
   Api__AllowAttachmentDownloads=true
   Api__AllowMessageDownloads=true
   Api__RateLimitPerMinute=120
   ```

2. In Tellr: **Admin → Mail-Archiver** – „Archiv-Suche anbieten“ einschalten und eine oder mehrere **Instanzen**
   anlegen (Name + Adresse, z. B. `https://archiv.example.com`). Jede Instanz wird **allen Benutzern**, einzelnen
   **Benutzern** oder **Gruppen** zugewiesen. Alternativ `MAILARCHIVER_URL=…` setzen (legt beim ersten Start eine
   Instanz „Standard“ für alle an).
3. Jeder Benutzer erzeugt im Mail-Archiver einen **persönlichen API-Schlüssel** (`ma_…`) und hinterlegt ihn je
   zugewiesener Instanz unter **Einstellungen → Mail-Archiv** (oder direkt auf der Seite *Archiv*). So gelten die
   Sichtbarkeitsregeln des Archivs – Administratoren des Archivs sehen alles, Benutzer nur ihre Konten.

Deep-Link für Suchen: `/archive?q=Rechnung&from=2026-01-01`

### Hinweise

- Die Schlüssel werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.
- Überschreitet ein Benutzer das Anfragelimit des Archivs (HTTP 429), zeigt Tellr einen Hinweis.
- Die Archiv-API ist rein lesend; Tellr verändert keine archivierten Daten.

## Paperless-ngx

Anbindung an [Paperless-ngx](https://docs.paperless-ngx.com) über dessen REST-API:

| Wo | Funktion |
|---|---|
| **Editor** (*Anhängen → Aus Paperless …*) | Dokumente per Volltext sowie nach Korrespondent, Dokumenttyp und Tag suchen (mit Vorschaubild und Trefferausschnitt, Vorschau als PDF im neuen Tab); **anhängen** als durchsuchbares Archiv-PDF oder im Original, oder einen **Freigabelink** (7/30/90 Tage oder unbegrenzt) einfügen |
| **Nachrichtenansicht** (Blatt-Symbol am Anhang) | Anhang **an Paperless übergeben** – Titel, Korrespondent, Dokumenttyp und Tags optional; ohne Angaben ordnet Paperless über seine Zuordnungsregeln selbst zu. Tellr verfolgt die Verarbeitung und meldet Erfolg (mit „Öffnen“) oder den Grund des Scheiterns, z. B. ein Duplikat |
| **Bereich „Paperless“** (Menü links) | Dokumente durchsuchen und filtern (Korrespondent, Dokumenttyp, Tag, Sortierung), ansehen (PDF-Vorschau, erkannter Text, Metadaten), herunterladen (Archiv-PDF oder Original), **per Mail senden** – als Anhang oder Freigabelink (7/30 Tage, unbegrenzt) – und in Paperless öffnen. Deep-Link: `/paperless?q=Rechnung&id=42` |
| **Einstellungen → Paperless** | Eigener API-Token, Übersicht (Dokumente, Posteingang, Tags) |

### Einrichtung

1. In Tellr: **Admin → Paperless** – „Paperless anbieten“ einschalten und eine oder mehrere **Instanzen** anlegen
   (Name + Adresse der Paperless-Oberfläche, z. B. `https://paperless.example.com`, ohne `/api`). Jede Instanz wird
   **allen Benutzern**, einzelnen **Benutzern** oder **Gruppen** zugewiesen. Alternativ `PAPERLESS_URL=…` setzen
   (legt beim ersten Start eine Instanz „Standard“ für alle an).
2. Jeder Benutzer erzeugt in Paperless unter **Mein Profil → API-Auth-Token** einen Token und hinterlegt ihn je
   zugewiesener Instanz unter **Einstellungen → Paperless** (oder direkt im Auswahldialog des Editors). So gelten die Berechtigungen
   aus Paperless – jeder sieht nur die Dokumente, die er dort sehen darf.

### Hinweise

- Die Tokens werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.
- Freigabelinks zeigen auf die eigene Paperless-Instanz (`/share/…`) – sie muss für die Empfänger erreichbar sein.
- Übergaben an Paperless und erzeugte Freigabelinks landen im Audit-Log.

## BookStack (Wiki)

Anbindung an das Wiki [BookStack](https://www.bookstackapp.com) über dessen REST-API:

| Wo | Funktion |
|---|---|
| **Bereich „Wiki“** (Menü links) | Bücher mit Kapiteln und Seiten durchblättern, im Wiki suchen (Seiten, Kapitel, Bücher), Seiten lesen (mit Tags, Buch › Kapitel, letzter Änderung), **per Mail senden** – als Link oder mit dem Seiteninhalt –, **in einen Chat senden**, Link kopieren und in BookStack öffnen. Deep-Links: `/wiki?book=3&page=42`, `/wiki?q=VPN` |
| **Befehlspalette** (Strg/⌘+K) | Passende Wiki-Seiten erscheinen beim Tippen, „Im Wiki suchen“ öffnet die volle Suche |
| **Editor** (*Anhängen → Aus BookStack …*) | Seiten suchen oder im Buch auswählen und als **Link** einfügen (mehrere auf einmal, Doppelklick fügt direkt ein) |
| **Team-Chat** (*Anhängen → Wiki-Seite verlinken …*) | Derselbe Auswahldialog – die Seiten landen als Links in der Nachricht (auch in Mattermost, Nextcloud Talk und Teams) |
| **KI-Chat** (Schalter „Wiki“) | Die KI sucht zu jeder Frage passende Seiten (die Stichwörter wählt das Modell), liest die besten vier im Volltext und zitiert sie mit Nummern; die Zitate führen direkt zur Seite in BookStack. Kombinierbar mit „Postfach durchsuchen“ |
| **Einstellungen → BookStack** | Eigener API-Token (Token-ID + Secret) |

### Einrichtung

1. In Tellr: **Admin → BookStack** – „BookStack anbieten“ einschalten und eine oder mehrere **Instanzen** anlegen
   (Name + Adresse der BookStack-Oberfläche, z. B. `https://wiki.example.com`, ohne `/api`). Jede Instanz wird
   **allen Benutzern**, einzelnen **Benutzern** oder **Gruppen** zugewiesen. Alternativ `BOOKSTACK_URL=…` setzen
   (legt beim ersten Start eine Instanz „Standard“ für alle an).
2. In BookStack braucht die Rolle der Benutzer die Berechtigung **„Auf System-API zugreifen“**
   (*Einstellungen → Rollen*).
3. Jeder Benutzer erstellt in BookStack unter **Mein Konto → Zugriff & Sicherheit → API-Token** einen Token und
   hinterlegt Token-ID und Secret je zugewiesener Instanz unter **Einstellungen → BookStack** (oder direkt im
   Wiki-Bereich). Der KI-Chat durchsucht alle eingerichteten BookStack-Instanzen. So gelten
   die Berechtigungen aus BookStack – jeder sieht nur, was er dort sehen darf.

### Hinweise

- Das Secret wird verschlüsselt gespeichert und nie an den Browser zurückgegeben; es geht nur an die Adresse,
  unter der es hinterlegt wurde (nach einer Änderung der Admin-URL muss es neu eingegeben werden).
- Bilder in Wiki-Seiten lädt der Browser direkt von BookStack – mit der Speicheroption `local_secure` erscheinen
  sie nur, wenn man im selben Browser auch in BookStack angemeldet ist.
- BookStack-API-Tokens laufen ab (Standard: ein Jahr) – danach in BookStack verlängern und neu hinterlegen.
- Tellr liest nur aus BookStack und legt dort nichts an – Leserechte in BookStack genügen.

## Zammad (Helpdesk)

Anbindung an den Helpdesk [Zammad](https://zammad.org) über dessen REST-API – mit den Rechten des persönlichen
Zugriffstokens jedes Benutzers:

| Wo | Funktion |
|---|---|
| **Bereich „Zammad“** (Menü links) | Ansichten aus Zammad (z. B. „Meine zugewiesenen Tickets“, „Offene Tickets“) mit Zählern, Ticketsuche, Ticket mit Verlauf (E-Mails, Notizen, Telefonnotizen, Anhänge, eingebettete Bilder; externe Bilder erst auf Klick), **per E-Mail antworten** (Zammad versendet über den Kanal der Gruppe), **Notiz/Telefonnotiz** (intern oder öffentlich) mit Anhängen, Status danach setzen; **Status** (inkl. Wiedervorlage bei „warten auf …“), **Priorität**, **Gruppe** und **Zuständigkeit** ändern; **Neues Ticket**. Deep-Links: `/zammad?id=42`, `/zammad?view=my_assigned`, `/zammad?q=Drucker` |
| **Mail** (Rettungsring-Symbol an einer geöffneten Mail) | **Ticket aus der Mail anlegen** (Kunde = Absender, Gruppe, Priorität, Status, mir zuweisen) oder die Mail **an ein offenes Ticket des Absenders hängen** – mit Anhängen und eingebetteten Bildern. Standard: als eingehende Kunden-Mail (Zammad verschickt dabei nichts, Antworten des Kunden landen dank Message-ID im Ticket), wahlweise als interne Notiz |
| **Kontakt-Verlauf** / **Anrufkarte** | Tickets der Person (Adresse bzw. Rufnummer) oder der Firma (Domain); offene Tickets erscheinen auf der Anrufkarte unter „Offene Vorgänge“ |
| **Befehlspalette** (Strg/⌘+K) | Passende Tickets beim Tippen |
| **KI-Chat** (Schalter „Zammad“) | Ticketsuche (mit Verlauf der besten Treffer) und – falls eingerichtet – die Wissensdatenbank von Zammad |
| **Einstellungen → Zammad** | Eigener Zugriffstoken je Instanz |

### Einrichtung

1. In Tellr: **Admin → Zammad** – „Zammad anbieten“ einschalten und eine oder mehrere **Instanzen** anlegen
   (Name + Adresse der Zammad-Oberfläche, z. B. `https://support.example.com`, ohne `/api`). Jede Instanz wird
   **allen Benutzern**, einzelnen **Benutzern** oder **Gruppen** zugewiesen. Alternativ `ZAMMAD_URL=…` setzen
   (legt beim ersten Start eine Instanz „Standard“ für alle an).
2. In Zammad muss **Token-Zugriff** erlaubt sein (*Einstellungen → System → API → „Token-Zugriff“*).
3. Jeder Benutzer erzeugt in Zammad unter **Profil → Token-Zugriff** einen Token mit der Berechtigung
   **`ticket.agent`** (Kundenkonten: `ticket.customer` – dann nur lesend) und hinterlegt ihn unter
   **Einstellungen → Zammad**.

### Hinweise

- Der Token wird verschlüsselt gespeichert und nur an die Adresse geschickt, unter der er hinterlegt wurde.
- Die Ticketsuche nutzt die Suche von Zammad – ohne Elasticsearch ist sie dort eingeschränkt (vor allem bei
  mehreren Suchwörtern). Kontakt-Verlauf und Anrufkarte kommen ohne Elasticsearch aus (Tickets je Kunde); Rufnummern
  findet Zammad aber nur mit Elasticsearch.
- Status „zusammengefasst“/„entfernt“, Tags, Verknüpfungen und Zeiterfassung bearbeitet man weiter in Zammad.

## Checkmk (Monitoring)

Anbindung an [Checkmk](https://checkmk.com) (ab 2.1) über dessen REST-API – mit den Rechten des Checkmk-Benutzers,
den jeder Tellr-Benutzer hinterlegt:

| Wo | Funktion |
|---|---|
| **Bereich „Monitoring“** (Menü links, Zähler = unbehandelte CRIT/DOWN) | Alle aktuellen Probleme (Hosts nicht UP, Services nicht OK; nur harte Zustände, Services nicht erreichbarer Hosts ausgeblendet), unbehandelte zuerst, gruppiert nach Firma; **quittieren**, **Wartung** (1 h, 4 h, 24 h, 1 Woche), **Zammad-Ticket** aus dem Alarm, in Checkmk öffnen. Deep-Links: `/monitoring?domain=kunde.de`, `/monitoring?host=srv01` |
| **Firmenseite** (Abschnitt „Monitoring“) | Zugeordnete Hosts mit Zustand und ihre Probleme; **Zuordnung** bearbeiten |
| **Kontakt-Verlauf** / **Anrufkarte** | Aktuelle Probleme der Firma (Quelle „Monitoring“) – auf der Anrufkarte als „2 offene Probleme“, sobald jemand mit einer Adresse der Firma anruft |
| **Automationen** | Auslöser „Neues Monitoring-Problem“ (optional nur einer Firma, nur CRIT) → Aufgabe, Chat, Ticket … |

### Zuordnung von Hosts zu Firmen

Checkmk bleibt unverändert – die Zuordnung steckt in Tellr (Firmenseite → *Monitoring → Zuordnung*) und gilt für alle,
die dieselbe Site nutzen. Je Firma beliebig viele Regeln:

- **Ordner** – z. B. `kunden/muster`, mit allen Unterordnern (Vorschläge aus Checkmk, wenn der Benutzer Ordner lesen darf)
- **Host-Label** – `schlüssel:wert`, z. B. `kunde:muster`
- **Host-Gruppe** – Name der Gruppe
- **Host-Name** – mit `*` als Platzhalter, z. B. `muster-*`

### Einrichtung

1. In Checkmk für jeden Tellr-Benutzer einen **Automationsbenutzer** anlegen (*Setup → Benutzer*, „Automation-Secret
   für Maschinenkonten“) oder beim eigenen Benutzer ein Automation-Secret setzen. Die Rolle bestimmt, welche Hosts er
   sieht; zum Quittieren und für Wartungen braucht sie die entsprechenden Berechtigungen.
2. In Tellr: **Admin → Checkmk** – „Checkmk anbieten“ einschalten und je Site eine **Instanz** anlegen (Adresse
   **mit Site-Namen**, z. B. `https://monitoring.example.com/meinesite`). Alternativ `CHECKMK_URL=…`.
3. Jeder Benutzer trägt unter **Einstellungen → Checkmk** Benutzernamen und Secret ein.

### Hinweise

- Abfragen sind je Benutzer und Site eine Minute zwischengespeichert (Livestatus über `/domain-types/host` bzw.
  `/domain-types/service`); Quittieren und Wartungen verwerfen den Zwischenspeicher sofort.
- Ältere Checkmk-Versionen ohne Label/Gruppen-Spalten in der Host-Tabelle funktionieren – Zuordnungen per Label bzw.
  Gruppe greifen dort aber nicht.

## Zugriff nur aus bestimmten Netzen

Unter *Admin → Module → Zugriff nur aus bestimmten Netzen* legt die Administration benannte Netze an (IP-Adressen und
CIDR-Netze, IPv4/IPv6) und ordnet sie in einer Matrix den Modulen zu. E-Mail steht dort als eigene Zeile. Ein Modul ohne
Häkchen ist überall erreichbar; Änderungen wirken sofort.

- **Änderungen brauchen einen 2FA-Code** (Authenticator-App oder Wiederherstellungscode) und eine Browser-Anmeldung.
  Wer in Tellr keine 2FA hat – auch bei SSO –, richtet sie zuerst ein. Ein Konfigurationsimport ändert die Netze nicht.
- Von anderen Adressen wirkt ein Modul wie abgeschaltet: Bereich weg, Routen 403 (`module_network`, auch für API-Tokens),
  keine Inhalte in Kontakt-Verlauf, KI-Chat, Briefing, Kontakten, Aufgaben und Echtzeit-Meldungen. Bei Konto-Modulen
  (Microsoft, Google, IMAP, DAV, mailcow) sind die Konten dieses Typs ausgeblendet.
- **E-Mail** sperrt den Mailbereich aller Konten (Kalender und Kontakte bleiben) samt Mail-Werkzeugen, KI-Triage und
  Team-Posteingang.
- Öffentliche Zugänge bleiben frei: Buchungsseiten, sichere Links, Gast-Zugang zu Anrufen und Chats, Office-Server.
- `TRUST_PROXY` muss stimmen, sonst sieht Tellr nur die Adresse des Proxys. Der Admin-Bereich zeigt die erkannte
  eigene Adresse und warnt bei einem Proxy, dem Tellr nicht vertraut. Haben die Clients IPv6, auch das IPv6-Netz eintragen.
- Die Beschränkung selbst bleibt für Super-Admins von überall änderbar (kein Aussperren). Die Gesamtkonfiguration lässt
  sich nur aus einem Netz sichern oder einspielen, aus dem alle Module erreichbar sind.
- **Nicht erfasst:** Hintergrundarbeit (Automationen, Webhooks, Push-Meldungen, automatische Briefings) und bereits
  gespeicherte KI-Chats und Briefings. Nachrichten verbundener Chat-Dienste gehören zum Modul Chat.

## 3CX (Click-to-Call, eingehende Anrufe)

Anbindung an die Telefonanlage **3CX V20** über die **Call Control API**: Ein Klick auf eine
Telefonnummer in Tellr (Kontakte, Ansprechpartner) startet den Anruf über die eigene Nebenstelle.
Je nach Gerät klingelt zuerst das eigene Telefon bzw. die 3CX-App, nach dem Abheben wird gewählt;
Telefone mit direkter Anrufsteuerung (uaCSTA) wählen sofort. Ohne aktive Anbindung oder ohne
zugeordnete Nebenstelle bleiben Telefonnummern normale `tel:`-Links.

### Voraussetzungen

- 3CX V20 mit einer Lizenz **ab 8SC, Edition Enterprise bzw. AI** – nur dort gibt es die Call Control API.
- Tellr muss die Anlage per HTTPS erreichen (gleiche Adresse wie die 3CX-Verwaltung).

### Einrichtung

1. In 3CX: **Integrationen → API → Hinzufügen**
   - **Client-ID** vergeben (z. B. `tellr`) und **„3CX Call Control API Access“** aktivieren.
   - Unter den **zu überwachenden Nebenstellen** alle Nebenstellen eintragen, von denen aus Tellr-Benutzer
     anrufen sollen – andere lehnt 3CX ab.
   - Optional für die automatische Zuordnung: **„3CX Configuration API Access“** mit einer Rolle, die Benutzer lesen darf.
   - Den angezeigten **API-Schlüssel** sichern – 3CX zeigt ihn nur einmal.
2. In Tellr: **Admin → 3CX → Anlage hinzufügen** – Name, Adresse der Anlage, Client-ID und API-Schlüssel eintragen,
   „Verbindung testen“. Der Test zeigt die abrufbaren (überwachten) Nebenstellen. Unter **Zuweisung** festlegen, für
   wen die Anlage gilt: alle Benutzer (ohne Gäste), einzelne Benutzer oder Gruppen.
3. Unter **Nebenstellen der Benutzer** (bei mehreren Anlagen oben die Anlage wählen) jedem zugewiesenen Benutzer seine
   Nebenstelle zuordnen – von Hand oder mit **„Per E-Mail zuordnen“** (gleiche E-Mail-Adresse in Tellr und 3CX;
   bestehende Zuordnungen bleiben).
4. Benutzer wählen unter **Einstellungen → Telefonie** je Nebenstelle ihr bevorzugtes Gerät
   (Tischtelefon, App, Webclient) und ob Anrufe gemeldet werden, und können einen Probeanruf starten.

**Mehrere Anlagen:** Ein Benutzer kann auf jeder ihm zugewiesenen Anlage eine Nebenstelle haben. Eingehende Anrufe
meldet Tellr von allen (mit Namen der Anlage); angerufen wird über die im Bereich **Telefon** gewählte Anlage,
„Zurückrufen“ nutzt die Anlage, an der es geklingelt hat. Anrufliste, Telefonbuch, Kollegen und Status gelten für die
gewählte Anlage; Kontakt-Verlauf und Tagesabschluss nehmen die Anrufe aller Anlagen. Bestand aus älteren Versionen wird
beim ersten Start zur Anlage „Standard“ für alle, mit den bisherigen Nebenstellen.

### Bereich „Telefon“

Mit aktiver Anbindung gibt es in der Navigation den Bereich **Telefon**:

| Teil | Inhalt | Quelle in 3CX |
|---|---|---|
| **Wahlfeld** | Nummer oder Nebenstelle eintippen bzw. per Tastenfeld wählen, Enter startet den Anruf | Call Control API |
| **Laufendes Gespräch** | Gegenstelle und Zustand (klingelt, verbunden …) mit **Auflegen** – nur eigene Gespräche | Call Control API |
| **Mein Status** | Verfügbar, Abwesend, Nicht stören, Mittagspause, Dienstreise | Konfigurations-API |
| **Anrufliste** | Eigene Anrufe der letzten 14 Tage, nach Tagen gruppiert, Filter „Verpasste“, Rückruf per Klick | Konfigurations-API (Anrufbericht) |
| **Telefonbuch** | Firmen-Telefonbuch der Anlage durchsuchen (Name, Firma, Nummer), anrufen oder Mail schreiben | Konfigurations-API |
| **Kollegen** | Alle Nebenstellen mit Status, „telefoniert“ (bei überwachten Nebenstellen) und „abgemeldet“, Anruf auf Durchwahl oder Mobil | Konfigurations-API + Call Control |

### Eingehende Anrufe

Klingelt die Nebenstelle eines Benutzers, meldet Tellr den Anruf sofort – als Hinweis im Fenster,
Desktop-Benachrichtigung und Web Push, auf Wunsch mit Ton. Der Name kommt aus den **Kontakten des Benutzers**
(alle Konten und Kontaktquellen), sonst aus dem **3CX-Telefonbuch** bzw. von der Anlage; verglichen werden die
letzten neun Ziffern, sodass `+49 30 1234567` und `030 1234567` zueinander passen. Wird der Anruf angenommen,
verschwindet der Hinweis; hört es auf zu klingeln, ohne dass abgehoben wurde, bleibt **„Verpasster Anruf von …“**
mit **„Zurückrufen“** (Click-to-Call) stehen.

- Quelle ist der **WebSocket der Call Control API** (`wss://…/callcontrol/ws`, gleiche Freigabe wie Click-to-Call,
  nur für überwachte Nebenstellen). Ist er nicht erreichbar, fragt Tellr die Anlage alle 3 Sekunden ab
  (eine Anfrage für alle Nebenstellen) und versucht es weiter; das Server-Log meldet das einmal als Warnung.
- Anrufe über **Warteschlangen und Ringgruppen** erscheinen mit „über …“. Hört es dort ohne Annahme auf zu klingeln,
  gilt der Anruf nicht als verpasst – eine Kollegin kann ihn angenommen haben.
- Nach einem Click-to-Call aus Tellr klingelt bei manchen Geräten zuerst das eigene Telefon – das meldet Tellr
  nicht als eingehenden Anruf.
- Abschaltbar je Benutzer unter **Einstellungen → Telefonie → Eingehende Anrufe**; Ton und
  Desktop-Benachrichtigungen folgen *Einstellungen → Benachrichtigungen*.

Deep-Link: `/phone?number=+4930123456` füllt das Wahlfeld, `/phone?tab=contacts&q=Müller` sucht im Telefonbuch.

Für Status, Anrufliste, Telefonbuch und Kollegen braucht die API-Anwendung zusätzlich
**„3CX Configuration API Access“**. Die Anrufliste liest den Anrufbericht der Anlage – laut 3CX-Community
klappt das nur mit der Rolle **System-Eigentümer** (System Owner); mit „System-Administrator“ bleibt sie leer
oder liefert einen Fehler. **Konsolenbeschränkungen** (IP-Freigaben für die 3CX-Verwaltung) gelten auch für die API:
Ist eine aktiv, die IP-Adresse des Tellr-Servers freigeben – sonst stuft 3CX die Anwendung trotz
„System-Eigentümer“ als einfachen Benutzer ein, und die Anrufliste meldet HTTP 403. „Verbindung testen“ zeigt die
Rolle, die 3CX tatsächlich vergibt („owners“ ist richtig). Jeder Benutzer sieht nur die Anrufe seiner eigenen Nebenstelle; Benutzer,
die in 3CX „im Telefonbuch ausblenden“ haben, erscheinen nicht unter Kollegen. Fehlt die Freigabe,
zeigen die Reiter einen Hinweis, Wahlfeld und Auflegen funktionieren trotzdem.

Alternativ per Umgebung vorbelegen (legt einmalig eine Anlage „Standard“ für alle an, solange keine existiert):

```env
THREECX_URL=https://firma.3cx.de
THREECX_CLIENT_ID=tellr
THREECX_API_KEY=…
```

### Hinweise

- Die Nebenstelle legt **nur der Admin** fest – Benutzer können nicht von fremden Apparaten aus anrufen.
- Nummern werden vor dem Wählen bereinigt: `+49 (0) 30 123-45` → `+493012345`. Versteht die Anlage
  kein führendes `+`, im Admin-Bereich einen Ersatz (z. B. `00`) eintragen.
- Strg/⌘/Umschalt-Klick auf eine Nummer öffnet weiterhin den normalen `tel:`-Link.
- Der API-Schlüssel wird verschlüsselt gespeichert und nie an den Browser zurückgegeben.

## Mattermost, Nextcloud Talk & Teams im Chat

Zusätzlich zum eingebauten Team-Chat kann jeder Benutzer externe Chat-Dienste anbinden. Deren Unterhaltungen
erscheinen in derselben Chat-Liste (Kennzeichnung „Mattermost“/„Talk“/„Teams“, Filter oben in der Liste) und werden dort
gelesen und beantwortet. Tellr spricht dabei im Namen des Benutzers mit dem Dienst – es gelten dessen Rechte.

### Einrichtung

*Einstellungen → Chat → Verbundene Dienste*:

- **Mattermost:** Adresse plus **persönliches Zugriffstoken** (*Profil → Sicherheit → Persönliche Zugriffstoken*;
  muss in der Systemkonsole unter *Integrationen → Integrationsverwaltung* erlaubt sein) **oder** Benutzername und
  Passwort. Mit Passwort erneuert Tellr die Sitzung bei Ablauf selbst; bei aktiver Zwei-Faktor-Anmeldung bitte ein
  Token verwenden.
- **Nextcloud Talk:** Nextcloud-Adresse, Benutzername und **App-Passwort** – oder mit einem Klick die Zugangsdaten
  eines bereits eingerichteten Nextcloud-Kontos übernehmen.
- **Microsoft Teams:** ein bereits eingerichtetes **Microsoft-365-Konto** wählen. Tellr braucht dafür zusätzlich die
  delegierte Graph-Berechtigung **`Chat.ReadWrite`**. Fehlt sie, bietet der Dialog „Bei Microsoft zustimmen“ an
  (einmalige Anmeldung, danach wird die Verbindung automatisch eingerichtet). Angefragt wird sie nur für Konten,
  die Teams verbinden – bestehende Mail-Konten bleiben unberührt. Erlaubt die Organisation keine
  Benutzerzustimmung, zeigt Microsoft „Administratorgenehmigung erforderlich“. Nach „Zur Anwendung zurückkehren“
  bietet Tellr dann „Als Admin zustimmen“ (Microsoft-Admin meldet sich direkt an, die Teams-Verbindung wird danach
  eingerichtet) oder „Link kopieren“ (Zustimmungs-Link an den Admin weitergeben) an – auch wenn Tellr nur für die
  eigene Organisation eingerichtet ist. Alternativ: *Admin → Dienste & Anmeldung → Microsoft „Automatisch einrichten“* erneut ausführen (die
  automatisch eingerichtete App enthält `Chat.ReadWrite` inkl. Administratorzustimmung) bzw. bei manueller
  App-Registrierung `Chat.ReadWrite` ergänzen und zustimmen. Nur Geschäfts-/Schulkonten, keine privaten Microsoft-Konten.
  Für den **Online-Status** der Teams-Kontakte zusätzlich `Presence.Read.All` (wird bei „Bei Microsoft zustimmen“
  mit angefragt und ist in der automatisch eingerichteten App enthalten). Bestehende Teams-Verbindungen zeigen den
  Status, sobald die Berechtigung erteilt ist – Tellr prüft das selbst alle 30 Minuten.

Zugangsdaten werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.

### Funktionsumfang

| | Mattermost | Nextcloud Talk | Microsoft Teams |
|---|---|---|---|
| Direktnachrichten, Gruppen/Kanäle lesen & schreiben | ✓ | ✓ | Chats (1:1, Gruppen, Besprechungen) – keine Team-Kanäle |
| Antworten (Mattermost: als Thread-Antwort), Reaktionen | ✓ | ✓ | ✓ (Antwort als Zitat) |
| Bearbeiten / Löschen eigener Nachrichten | ✓ | ✓ (ab Nextcloud 28 bzw. je nach Talk-Version) | ✓ |
| Dateien senden und öffnen | ✓ | ✓ (Ablage im Talk-Ordner, Freigabe in die Unterhaltung) | nur öffnen (Anhänge, eingebettete Bilder) |
| Echtzeit | WebSocket | Abfrage alle 10 s (Browser offen) bzw. 60 s, geöffnete Unterhaltung per Long-Polling sofort | Abfrage alle 15 s (Browser offen) bzw. 60 s, geöffnete Unterhaltung alle 4 s |
| „schreibt …“ / Online-Status | ✓ / ✓ (jede Minute abgefragt) | – / Direktnachrichten | – / ✓ (jede Minute abgefragt, braucht `Presence.Read.All`) |
| Lesebestätigungen | – | Direktnachrichten | – (Lesestand wird an Teams gemeldet) |
| Eingehende Anrufe (Hinweis, Desktop, Web Push) | Direktnachrichten & Gruppen (Calls-Plugin), sofort | Sobald jemand anderes in einem Raum einen Anruf startet (Raum-Einstellung „Anruf-Benachrichtigungen“ aus Talk gilt); verpasste 1:1-Anrufe | „Anruf gestartet“ in 1:1- und Gruppenchats; verpasste 1:1-Anrufe |
| Suche | ✓ | ✓ (Nextcloud-Suche) | ✓ (Microsoft Search) |
| Neue Unterhaltung | Direktnachricht, privater Kanal (im ersten Team) | Direktnachricht, Gruppe | Direktnachricht, Gruppenchat |

### Hinweise

- **Stummschalten und Anheften** gelten nur in Tellr, der Dienst selbst bleibt unverändert.
- **Benachrichtigungen** (Hinweis, Desktop, Web Push) gibt es für Direktnachrichten immer, in Gruppen und Kanälen nur
  bei Erwähnung (`@Name`, `@all`/`@channel`/`@here`).
- Mitglieder, Namen und Beschreibungen werden im jeweiligen Dienst verwaltet; die Detailansicht zeigt sie an und
  verlinkt auf die Unterhaltung im Original.
- **Anrufe** finden immer im jeweiligen Dienst statt – Tellr klingelt nur und bietet „Beitreten“ bzw. „Zurückrufen“
  an. Talk und Teams werden abgefragt, das Klingeln kommt daher mit der Abfrageverzögerung (bei geschlossenem Browser
  bis zu einer Minute); was in der Zeit schon wieder beendet wurde, erscheint als „Verpasster Anruf“. Teams: Graph
  zeigt nur die Chat-Systemnachrichten zu Anrufen, nicht das Klingeln selbst – kommt bei einem 1:1-Anruf keine
  „Anruf gestartet“-Meldung, meldet Tellr ihn erst nach dem Ende als verpasst. Besprechungschats klingeln nicht
  (dafür gibt es die Terminerinnerung), zeigen aber „Anruf läuft“.
- Mattermost-Reaktionen werden über Emoji-Namen abgebildet; eigene (Custom-)Emojis erscheinen als `:name:`.
- Teams liefert keine Ungelesen-Zähler: Beim Start zeigt Tellr „1“ für ungelesene Chats, danach wird mitgezählt.
- Tellr ruft die Dienste serverseitig auf – der Tellr-Server muss Mattermost, Nextcloud bzw. Microsoft Graph erreichen können.
- Abschalten der Anbindungen für die ganze Instanz: `CHAT_BRIDGES=false`.
