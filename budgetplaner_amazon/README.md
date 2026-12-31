# Budgetplaner Amazon-Bestellungen

Meldet sich einmal täglich bei Amazon an, liest die Bestellseiten und liefert sie an deinen Budgetplaner.

## Einrichtung

1. Im Budgetplaner unter **Amazon-Bestellungen** ein Liefer-Token erzeugen.
2. Hier unter **Konfiguration** eintragen:
   - `budget_url`: Adresse des Budgetplaners, z. B. `https://budget.example.de`
   - `token`: das Liefer-Token
   - `hour`: Stunde des täglichen Abrufs (Standard 9; der genaue Zeitpunkt wird um bis zu 40 Minuten versetzt)
3. Add-on starten, **Benutzeroberfläche öffnen** und mit Amazon verbinden.

## Sicherheit

- E-Mail, Passwort und die Amazon-Sitzung liegen nur im Datenordner dieses Add-ons (`/data/state.json`), nicht im Budgetplaner.
- Die Bedienseite ist nur über Home Assistant erreichbar.
- Je Lauf gibt es höchstens einen Passwortversuch. Lehnt Amazon ab oder fragt nach einem Code, pausiert der automatische Abruf,
  bis du in der Bedienseite reagierst.
