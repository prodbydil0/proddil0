# Ghidul tău pentru magazinul prod.dil0

Butoanele din admin sunt în engleză. Aici le găsești scrise exact ca pe ecran.

- **Magazinul:** `https://domeniul-tau/`
- **Adminul tău:** `https://domeniul-tau/studio-admin`. Nu apare nicăieri în magazin. Salvează-l la favorite.

## 1. Pornești magazinul pe calculator

1. Instalează [Node.js](https://nodejs.org/) versiunea 22 sau mai nouă.
2. Deschide `INSTALL.bat`. Doar prima dată.
3. Deschide `START-WEBSITE.bat` și lasă fereastra deschisă cât lucrezi.
4. Mergi la `http://localhost:3000/studio-admin` și alege o parolă.

`STOP-WEBSITE.bat` oprește magazinul. `UPDATE.bat` face un backup și instalează versiunea nouă, dacă ai luat proiectul cu Git.

Pe un server public, la prima intrare adminul cere și un cod. Codul e scris în logul serverului. Așa nimeni nu poate pune parola înaintea ta.

**Ai uitat parola?** Scrie una nouă la `ADMIN_PASSWORD=` în fișierul `.env` și repornește.

## 2. Beat-uri

### Adaugi un beat
1. **Beats**, apoi **Add a beat**.
2. Trage fișierele în pagină: coperta, preview-ul cu tag, MP3, WAV și ZIP-ul cu stems. Dacă numele fișierului conține titlul, BPM-ul și tonalitatea, ele se completează singure. Exemplu: `Night Drive 142bpm F#min.wav`.
3. **Save and publish** îl pune în magazin. **Save as draft** îl ține ascuns.

Preview-ul trebuie să fie altă înregistrare decât MP3-ul fără tag. Magazinul refuză același fișier, ca să nu dai beat-ul gratis din greșeală.

Pentru lansare la o dată anume, completează **Release date**. Beat-ul apare singur atunci.

### Mai multe deodată
**Upload several**, apoi tragi toate fișierele. Se grupează după titlu și se salvează ca drafturi.

### Restul
| Vrei să | Apasă |
| --- | --- |
| Ascunzi un beat pentru un timp | **Hide**. Îl pui înapoi cu **Publish** |
| Îl scoți din magazin | **Remove**. Îl găsești la **Removed**, cu **Restore** |
| Îl ștergi de tot | În **Removed**, **Delete**. Nu merge dacă are comenzi plătite |
| Îl pui primul pe pagină | **Edit**, bifează **Feature on the home page** |
| L-ai vândut în altă parte | **Edit**, **Mark as sold elsewhere** |

Clienții care au cumpărat deja își păstrează fișierele și contractul, orice faci cu beat-ul.

Cele șase beat-uri de la început sunt demo, cu sunet făcut de cod. Pe site-ul public nu pot fi cumpărate. Înlocuiește-le cu ale tale.

## 3. Cum arată magazinul

**Design and text.** În dreapta vezi magazinul în timp ce modifici, pe telefon, tabletă sau calculator. Vizitatorii văd schimbarea doar după ce apeși butonul **Publish** cu numărul de modificări. **Discard** renunță la modificări.

- Teme gata făcute: Forest Emerald & Rose (cea de acum, ca în versiunea ta), Obsidian & Emerald, Obsidian & Electric Lime și celelalte.
- Culori, fonturi, colțuri, animații, texte, imaginea principală, linkuri sociale, secțiuni ascunse sau vizibile.

Poza mare de pe prima pagină se schimbă la **Hero photo**. Pune o poză lată, de cel puțin 2000 de pixeli. Textul despre tine de pe prima pagină e un exemplu: rescrie-l cu vorbele tale.

Ce ai personalizat în versiunea veche a rămas la fel.

## 4. Bani

Magazinul acceptă doar PayPal și lucrează în unul din două moduri.

### Acum: butoanele tale PayPal (Hosted Buttons)
PayPal nu spune magazinului ce comandă s-a plătit. De aceea:

1. Clientul plătește și îți trimite din pagina comenzii codul tranzacției.
2. La **Payments** apare **Customers waiting for you**.
3. Caută codul în PayPal, la Activity. Verifică suma, moneda și că banii au ajuns.
4. Confirmă. Clientul primește fișierele și email-ul.

**Nu confirma niciodată fără să vezi banii în PayPal.** Un cod trimis de client nu e o dovadă.

### Recomandat: confirmare automată
1. Intră pe [developer.paypal.com](https://developer.paypal.com/dashboard/), **Apps & Credentials**, **Live**.
2. Copiază **Secret** în `.env`, la `PAYPAL_CLIENT_SECRET=`.
3. Adaugă un webhook la adresa `https://domeniul-tau/api/webhooks/paypal`, cu evenimentele `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED` și `PAYMENT.CAPTURE.REVERSED`.
4. Copiază **Webhook ID** la `PAYPAL_WEBHOOK_ID=` și repornește.

Codurile promo, prețurile schimbate și plata mai multor beat-uri deodată merg doar în acest mod. Butoanele fixe cer mereu prețul setat în PayPal.

### Moldova
Din sursele găsite, conturile din Moldova par să poată primi plăți, dar sursele nu sunt oficiale. Verifică în contul tău, înainte de lansare, că poți **primi** plăți. Plata cu cardul direct în pagină nu e inclusă, pentru că nu am găsit Moldova printre țările acceptate.

### Refund
Îl faci din PayPal. În modul automat magazinul află singur, iar la refund complet oprește descărcările. În modul cu butoane, deschizi comanda la **Orders** și scrii suma la **Record a refund**. Asta doar notează refundul, nu mută bani.

Un beat exclusiv nu revine singur în magazin după refund.

### Prețuri și licențe
**Licenses and prices.** Orice schimbare e valabilă doar pentru comenzile noi. În modul cu butoane, un preț diferit de cel din PayPal blochează cumpărarea acelui produs.

Textele licențelor sunt cele din versiunea veche. Arată-le unui jurist înainte să vinzi mult.

## 5. Comenzi, clienți și servicii

- **Overview** îți arată întâi ce te așteaptă, apoi vânzările, ascultările și vizitele. Toate cifrele vin din baza ta de date.
- **Orders**: fiecare comandă, cu fișiere, contract și plată.
- **Service projects**: comenzile de Mix & Master și Custom Beat. Vezi cererea, descarci fișierele clientului, schimbi statusul și urci rezultatul.
- **Customers**: cine a cumpărat și cât.
- **Promo codes**: procent sau sumă fixă, subtotal minim, dată de sfârșit, număr maxim de folosiri. Le poți modifica, opri și șterge.

### Cine e în magazin
**Visitors** arată un glob care se actualizează singur la 10 secunde. Punctele pline sunt oamenii care sunt acum în magazin, cele goale au fost mai devreme. Apasă pe o țară sau pe un vizitator și globul se întoarce acolo. Butonul din colț îl face hartă plată.

Locul e estimat din adresa IP. Când intri tu de pe calculatorul pe care rulează magazinul, apari la „Unknown place”. E normal, dar vizita se numără.

## 6. Linkuri private pentru artiști și label-uri

1. **Private vaults**, **Create a vault**.
2. Alege piesele. Poți folosi și beat-uri nepublicate.
3. Opțional: mesaj personal, parolă, dată de închidere, descărcare permisă.
4. **Create vault** îl salvează, apoi **Copy link**.

Vezi de câte ori s-a deschis și ce s-a ascultat. **Revoke** închide linkul imediat. Trimite parola separat de link.

Oricine are linkul poate înregistra ce aude. Pentru piese importante lasă varianta cu tag.

## 7. Email-uri

1. Fă cont la [Resend](https://resend.com) sau [Brevo](https://www.brevo.com).
2. Verifică domeniul cu înregistrările DNS pe care ți le dau.
3. Pune cheia în `.env`, la `RESEND_API_KEY=` sau `BREVO_API_KEY=`.
4. În admin, la **Settings**, completează **Sender**, **Support email** și **Your email**.

Fără cheie, email-urile se văd la **Emails**, dar nu pleacă. Clientul își găsește oricum fișierele pe pagina comenzii.

## 8. Backup

- În fiecare zi se face singur o copie a bazei de date. Se păstrează 14 zile.
- **BACKUP.bat** face un ZIP cu tot: baza de date, muzica, fișierele clienților și coperțile. Fă-l o dată pe săptămână și copiază ZIP-ul în altă parte.
- **Backup and export** din admin descarcă baza de date și liste pentru Excel. Tot acolo poți restaura o copie.

ZIP-ul conține date despre clienți și masterele tale. Nu-l trimite nimănui.

## 9. Publici magazinul

Cel mai simplu e [Render](https://render.com): New, Blueprint, alegi proiectul din GitHub și fișierul `render.yaml` face restul. Pașii compleți sunt în [DEPLOYMENT.md](DEPLOYMENT.md). Pe scurt:

1. Alege un hosting cu **disc persistent**. Planurile gratuite fără disc șterg beat-urile și comenzile la fiecare repornire. Ghidul vechi le recomanda. Nu le folosi pentru vânzări reale.
2. Pune variabilele din `.env.example`, cu `NODE_ENV=production` și `APP_URL=https://domeniul-tau`.
3. Leagă domeniul și verifică să meargă `https://`.
4. Fă o cumpărare de test în PayPal Sandbox, apoi una reală mică, și dă refund.

### Înainte de lansare
**Launch check** din admin îți arată singur ce e gata și ce lipsește. Tot acolo e adresa de webhook pentru PayPal, cu buton de copiere.

- [ ] Beat-urile demo sunt înlocuite sau scoase
- [ ] Contul PayPal poate primi plăți
- [ ] La cumpărarea de test a ajuns email-ul, și nu în Spam
- [ ] Parola de admin e lungă și nu o mai folosești nicăieri
- [ ] Există un backup în altă parte
- [ ] Ai citit licențele

## 10. Dacă ceva nu merge

| Problemă | Ce faci |
| --- | --- |
| Clientul a plătit și nu are fișiere | **Payments**, **Customers waiting for you** |
| Lipsește butonul de cumpărare | Beat-ul e demo, vândut, sau prețul diferă de butonul PayPal |
| Email-ul nu ajunge | **Emails** îți spune motivul |
| Magazinul nu pornește | Citește ultima linie din fereastra neagră. Dacă portul 3000 e ocupat, deschide `STOP-WEBSITE.bat` |
| Vrei versiunea veche | Pașii sunt în [DEPLOYMENT.md](DEPLOYMENT.md), la „Go back to version 2” |
