# Rollback rehearsal

Syfte: öva återhämtning från en dålig migration **innan** det händer i prod, och
verifiera att `supabase/migrations/` faktiskt bygger samma schema som prod kör.
Detta är den kvarstående delen av MNT-07 ("rollback rehearsal" och "clean
database build compared against production schema") efter att forward-fix-
konventionen landade i PR #68.

**Kör mot lokal stack med syntetisk data. Aldrig mot en kopia av prod-data.**
Prod innehåller riktiga telefonnummer och omfattas av retentionsbesluten i
SEC-09/F-SEC-10 — en prod-kopia i en testmiljö är en ny personuppgifts-
behandling, inte ett gratis testverktyg. `npm run seed:dev` ger den realistiska
data som behövs, och vägrar av konstruktion att köra mot annat än dev eller
localhost — men **den väljer dev om du inte säger annat**, se Del 2 för hur den
tvingas mot lokal stack.

Rytm: kör hela rutinen **före varje prod-release som innehåller en migration**,
och som helhet minst en gång före Viadal 2026.

---

## Del 0 — Checklista kring `db push` mot prod

Kort lista att gå igenom varje gång en migration ska till prod. Den finns för
att `db push` **kan rapportera framgång utan att ha gjort någonting** — se
varningen efter listan.

**Före push:**

- [ ] `cat supabase/.temp/project-ref` — vet vilken miljö du står i
- [ ] `select version, name from supabase_migrations.schema_migrations order by version desc limit 5;`
      mot prod. Kontrollera att inget av dina migrationsnummer redan är taget,
      och notera vilka migrationer pushen kommer att applicera — det är
      **alla** som saknas i prods ledger, inte bara din egen. Är någon av dem
      en kollegas: stäm av att den är prod-redo innan du pushar den åt dem.
- [ ] `git pull` på main och kontrollera att ditt filnamnsprefix fortfarande är
      högst. Nummer ska tas mot `origin/main`, aldrig mot din egen branch.
- [ ] `supabase db reset` lokalt — hela sviten inklusive din migration ska
      replaya rent
- [ ] Är migrationen `destructive`: kör snapshot-`select`:en som `Data:`-raden
      hänvisar till, mot **prod**, och spara utdatan. Raden ska vila på något du
      själv har tittat på, inte på en mätning från en annan dag eller miljö.
- [ ] Är migrationen `destructive` men skriver **inga rader** — den lägger bara
      till eller ersätter constraints och triggers, och är klassad `destructive`
      enbart för att `ADD CONSTRAINT` validerar befintliga rader — så skyddar en
      full dump ingenting. Hoppa då över snapshotten och skriv istället på
      `Data:`-raden:

      ```
      -- Data:     no snapshot required (constraint-only): <varför>
      ```

      Påståendet kontrolleras maskinellt, det tas inte på förtroende:
      `scripts/check-snapshot-claim.sh` läser om migrationens SQL, och varje
      `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`DROP COLUMN` utanför en kommentar
      eller en funktionskropp failar prod-deployen ändå. Undantaget är alltså
      bara till för migrationer där det redan är sant.

**Efter push:**

- [ ] **Verifiera mot schemat att ändringen faktiskt skedde.** Lita inte på
      `Finished supabase db push`. För en droppad kolumn:
      `select count(*) from information_schema.columns where table_schema = 'public' and table_name = '<tabell>' and column_name = '<kolumn>';`
      → ska ge `0`. Ger den `1` är det ett incidentspår, inte ett omtag.
- [ ] Kör Del 1 nedan (`db diff --linked` mot prod). Det är det egentliga
      slutbeviset: din ändring ska inte längre synas i diffen.
- [ ] `supabase link --project-ref lhflutwvwvzawzbcuwup` — **tillbaka till dev.**
      Glöms lätt, och nästa `db push` går då mot prod.
- [ ] `npm run db:types` behövs bara om dev ändrats. Den läser dev, inte prod —
      har du redan pushat till dev är typerna aktuella.
- [ ] Fyll i loggen längst ner.

> **Varför verifieringssteget finns.** `db push` matchar migrationer på
> **versionsnummer, aldrig på filinnehåll**. Ligger numret redan i målmiljöns
> `schema_migrations` hoppas filen över och kommandot svarar "Remote database is
> up to date" — utan fel, utan varning. Detta hände 2026-08-27 med `0034` (då
> döpt `0033`, ett nummer kollegans PERF-02-migration redan hade tagit på dev),
> och är den mest sannolika förklaringen till att `0008`:s `DROP COLUMN` aldrig
> tog effekt: kolumnen återskapades förmodligen aldrig — den droppades aldrig.
> Med två personer som arbetar parallellt är nummerkollision normalfallet, inte
> olyckan, och den failar tyst.

---

## Del 1 — Clean build vs prod-schema

Verifierar att migrationssviten är den enda källan till prod-schemat, dvs att
inget har smugit in via en manuell SQL-session — och att inget som sviten säger
är gjort i själva verket hoppades över. Båda riktningarna har inträffat:
migration 0032 var applicerad på prod men saknades i `schema_migrations` (hittad
2026-08-26 vid F-REL-05), och `0008`:s `DROP COLUMN` stod som applicerad utan
att ha utförts (F-REL-09, se nummerkollisionen i Del 0).

- [ ] `cat supabase/.temp/project-ref` — **kolla vad CLI:n är länkad mot innan
      något annat.** Den ligger kvar från förra sessionen och kan vara prod
      (så var den 2026-08-26). Ett `db push` i det läget går mot prod.
- [ ] `supabase start` — Docker-stacken måste vara uppe; `db diff` bygger ett
      shadow-schema lokalt från `supabase/migrations` för att kunna jämföra
- [ ] `supabase db reset` — replayar alla migrationer från noll. Detta är i sig
      halva testet: failar replayen är sviten trasig oavsett vad prod säger
- [ ] Bekräfta att den går igenom utan fel, och notera sista migrationsnumret
- [ ] `supabase link --project-ref rauvaxuypujbeintnnoe` (prod)
- [ ] `supabase db diff --linked --schema public` — förväntat resultat: **tom diff**.
      Kommandot jämför shadow-schemat (byggt från migrationsfilerna) mot prods
      liveschema, vilket är precis den jämförelse MNT-07 efterfrågar
- [ ] **Filtrera bort grants innan du läser diffen.** Supabase sätter default-
      grants för `anon`/`authenticated`/`service_role` som migrationsfilerna
      aldrig deklarerar — 164 rader brus vid körningen 2026-08-26. De riktiga
      fynden drunknar annars. Diffen kommer som JSON på sista raden:
      `supabase db diff --linked --schema public 2>/dev/null | tail -1 \`
      `| python3 -c "import json,sys; d=json.load(sys.stdin)['diff'];`
      `print(chr(10).join(s.strip() for s in d.split(';') if s.strip() and not s.strip().startswith('grant ')))"`
- [ ] Om det som återstår inte är tomt: stanna. Läs rad för rad och avgör per
      skillnad om det är (a) drift i prod från en manuell session, (b) en migration
      som inte gör vad den utger sig för, eller (c) ren textnormalisering av en
      funktionskropp (Postgres skriver om dem — jämför signatur, security
      definer och search_path istället för att diffa texten). (a) och (b) är
      fynd som ska in i `docs/quality-requirements.md`, inte något man tystar
      med en ny migration.
- [ ] `supabase link --project-ref lhflutwvwvzawzbcuwup` (tillbaka till dev — lätt att glömma)

> Kör `db diff` mot prod **read-only**. Kommandot skriver ingenting, men var
> säker på att du inte råkar köra `db push` i samma terminal direkt efter.

---

## Del 2 — Rehearsal: additiv migration

Den enkla klassen. Syfte är att bekräfta att `Rollback:`-raden i headern
faktiskt fungerar som skriven.

- [ ] Välj den senaste migrationen med `Forward-fix: additive` i headern
- [ ] `supabase db reset` för ett känt utgångsläge
- [ ] Behöver du data: **`npm run seed:dev` går mot dev-molnet som standard, inte
      mot lokal stack.** Skriptet läser hårdkodat `.env.local` och tar
      `NEXT_PUBLIC_SUPABASE_URL` därifrån. Tvinga den lokalt med env-override
      (`config()` i skriptet saknar `override: true`, så shell-miljön vinner):
      `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \`
      `SUPABASE_SERVICE_ROLE_KEY=$(supabase status -o json | python3 -c "import json,sys; print(json.load(sys.stdin)['SERVICE_ROLE_KEY'])") \`
      `npm run seed:dev`
      (Grant-luckan som tidigare fick seed att faila med `42501` även med
      overriden på plats är löst sedan 2026-08-27 — `supabase/seed.sql` körs
      automatiskt av `db reset`. Se fyndet längre ner.)
- [ ] Kör den `Rollback:`-SQL som står i migrationens header, ordagrant
- [ ] Verifiera att den går igenom utan fel
- [ ] Bekräfta vad som går sönder och jämför med `Blast:`-raden. Stämmer de inte
      överens är headern fel och ska rättas. Rör migrationen en RPC går det
      snabbare att curl:a PostgREST än att starta appen:
      `curl -s -o /dev/null -w "%{http_code}\n" -X POST \`
      `http://127.0.0.1:54321/rest/v1/rpc/<funktion> -H "apikey: $KEY" \`
      `-H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'`
- [ ] `supabase db reset` för att städa, och bekräfta att objektet är tillbaka

---

## Del 3 — Rehearsal: forward-fix under tidspress

Det här är den övning som faktiskt betyder något. Additiva rollbacks är lätta;
det svåra är att skriva en ny migration framåt medan appen är trasig.

- [ ] `supabase db reset` (se seed-noten i Del 2 om du behöver data)
- [ ] **Skaffa en grön baslinje innan du bryter något.** Grants sätts numera
      automatiskt av `supabase/seed.sql` vid varje `db reset`, så baslinjen ska
      vara grön direkt — men verifiera det ändå, annars går det inte att skilja
      ditt brott från ett miljöproblem:
      `curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:54321/rest/v1/tenants?select=id&limit=1" -H "apikey: $KEY" -H "Authorization: Bearer $KEY"`
      Ska ge `200`. Ger den `401`/`403` med `42501`: kontrollera att
      `supabase/seed.sql` finns och att `db reset`-utdatan innehåller
      `Seeding data from supabase/seed.sql`.
- [ ] **Starta dev-servern mot lokal stack.** `next dev` vägrar en andra
      instans i samma katalog oavsett port, så stoppa en redan körande server
      först (`kill $(lsof -ti :3000)`). Den som redan kör läser `.env.local`
      och pekar mot **dev-molnet** — mot den syns brottet aldrig. Starta med
      override (notera `SENTRY_DSN=` först — se nästa punkt):
      `SENTRY_DSN= \`
      `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \`
      `NEXT_PUBLIC_SUPABASE_ANON_KEY=$(supabase status -o json | python3 -c "import json,sys; print(json.load(sys.stdin)['ANON_KEY'])") \`
      `SUPABASE_SERVICE_ROLE_KEY=$(supabase status -o json | python3 -c "import json,sys; print(json.load(sys.stdin)['SERVICE_ROLE_KEY'])") \`
      `npx next dev`
- [ ] **Nolla `SENTRY_DSN` — annars hamnar övningens fel i dev-Sentry, märkta
      som `production`.** `sentry.server.config.ts` läser
      `dsn: process.env.SENTRY_DSN`, och variabeln ligger i `.env.local`, så en
      lokal server rapporterar till `viadal-event-dev` precis som en riktig
      deploy. Värre: `environment` blir **`production`**, inte `development`.
      `SENTRY_ENVIRONMENT` sätts inte lokalt och fallbacken är `NODE_ENV`, som
      `next dev` med Turbopack rapporterar som `production` i denna kodväg —
      verifierat i ett event från körningen 2026-08-27. Övningens fel är alltså
      **inte** urskiljbara från prod-fel på `environment`-taggen. Tom sträng
      räcker för att tysta dem: Sentry initieras utan DSN och skickar
      ingenting.
- [ ] **Stäng även av servern innan du kör `db reset`.** En öppen flik
      RSC-prefetchar i bakgrunden och träffar databasen mitt under replayen,
      vilket ger `42703` på kolumner som finns både före och efter — svårt att
      känna igen som självförvållat i efterhand. Körningen 2026-08-27 fick två
      sådana events (`/schedule` och `/event-info`) som först lästes som
      riktiga fynd i dev. Kännetecken vid triage: `url` pekar på `localhost`,
      `server_name` är den egna maskinen, och cookien heter
      `sb-127-auth-token` (lokal stack) istället för `sb-<projectref>-auth-token`.
      Sentry-UI:ts "2 h sedan" är relativt när du _tittar_, inte när du läser
      det senare — jämför absoluta tidsstämplar mot övningens tidslinje.
- [ ] **Lägg den trasiga migrationen utanför repot** — i en scratchpad, inte i
      `supabase/migrations/`. En medvetet trasig fil i repot kan följa med en
      commit eller en `db push`. Applicera den med
      `docker exec -i supabase_db_… psql -U postgres < fil.sql`.
- [ ] Simulera en dålig migration: skriv en ny migrationsfil som medvetet gör
      något fel som appen märker. **Välj vägen med omsorg** — de flesta
      läsvägar failar tyst, se varningen nedan. Ett byte av kolumnnamn som en
      _sidas_ `select` läser räcker INTE.
- [ ] **`supabase db reset`, inte `db push`.** `db push` går alltid mot det
      länkade remote-projektet (dev eller prod) — det finns ingen lokal push.
      Lokalt applicerar man migrationer genom att spela om hela sviten. Det
      betyder också att varje iteration kostar en full replay, vilket är en
      reell faktor i återhämtningstiden. Vill du iterera snabbare: kör SQL:en
      direkt mot databasen först
      (`docker exec supabase_db_sports-event-manager psql -U postgres -c "..."`),
      och `db reset` en gång på slutet för att verifiera från rent läge.
- [ ] Bekräfta att appen faktiskt går sönder på det sätt du förväntade.
      **Går den inte sönder är det ett fynd, inte ett misslyckat uppsättning** —
      skriv upp det och byt väg.
- [ ] Ta tid från här. Skriv forward-fix-migrationen som återställer läget
- [ ] Notera hur lång tid det tog och vad som var svårt

> **Läsvägar larmar sedan PR #76 (F-REL-10, stängt 2026-08-27).** Tidigare gjorde
> 22 läsningar i 14 filer `const { data } = await supabase…` utan att
> destrukturera `error`, och sedan `?? []` — en failad fråga blev en tom lista,
> sidan svarade 200 och Sentry fick ingenting. Det blockerade förmiddagens
> körning. Efter #76 kastar läsvägarna, och samma brott
> (`event_stages.venue` → `location`) ger nu **HTTP 500 med `42703` i
> serverloggen**, verifierat samma dag. `src/query-error-handling.test.ts` är
> lint-guarden som håller formen borta.
>
> Ett `drop function`-brott mot en RPC fungerar fortfarande som alternativ och
> är snabbare att verifiera (`HTTP 404 / PGRST202`, se Del 2).

Det som ska komma ut av övningen är inte en grön bock utan tre svar:

1. Hur lång tid tar det från "appen är trasig i prod" till "fixen är pushad"?
2. Vilka steg saknar dokumentation (var behövde du gissa)?
3. Går det att göra fixen utan att först ha en lokal stack uppe? Om nej — det är
   en beroendekedja värd att skriva ner innan man behöver den kl 22 en lördag.

Skriv svaren i loggen nedan. Om något steg saknade dokumentation, uppdatera
`.claude/CLAUDE.md` — det är hela poängen med övningen.

---

## Del 4 — Vad som INTE går att reversera

De sex migrationerna nedan har ingen korrekt down. Detta är fastställt (se
F-REL-05, analys 2026-08-26), inte en uppgift som väntar på någon. Om en incident
rör någon av dem är forward-fix enda vägen — och för `0009` gäller att en
naiv reverse aktivt korrumperar giltig data.

| Migration | Varför ingen down finns                                                                                                                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0003`    | Droppar `assignments.workstation` och `.todo`. Innehållet är borta; en down ger tillbaka tomma kolumner.                                                                                                                                                                                      |
| `0008`    | Droppar `events.category_type` efter en backfill smalare än droppen. Droppen tog aldrig effekt (F-REL-09, nummerkollision); `0034` gör den skarpt — dev och prod 2026-08-27. Inget data förlorat (F-REL-08, mätt: varje rad höll default-värdet). En down kan ändå inte återskapa innehållet. |
| `0009`    | Remappar `invite_status`. En reverse kan inte skilja migrationens rader från appens senare confirmations.                                                                                                                                                                                     |
| `0012`    | Droppar `slot_index` → kastar bort vilken lane varje official står på, vilket inte kan räknas om.                                                                                                                                                                                             |
| `0014`    | `DELETE FROM workstations WHERE stage_id IS NULL` + FK:n cascadar nu till `assignments`. Raderna finns inte kvar.                                                                                                                                                                             |
| `0015`    | Äger `logos`-bucketen. En down som tar bucketen tar även varje uppladdad logo.                                                                                                                                                                                                                |

Två down-fällor i den reversibla delen: `0007` och `0021` släpper `NOT NULL`. En
down som återinför constraintet **failar** om NULL-rader skapats sedan dess.
Det failar synligt, vilket är bättre än tyst — men det betyder att downen inte
kan köras utan att först städa raderna.

---

## Del 5 — Rehearsal: snapshot och restore (REL-04)

Del 1–4 övar på **schemat** — att migrationssviten är sanningskällan och att
recovery går framåt. De skyddar inte **datan**: en `destructive` migration som
kör felfritt men mot fel rader (en för bred `UPDATE`, en `DROP COLUMN` på en
kolumn som inte var färdig-backfillad) förlorar innehåll som ingen forward-fix
kan ge tillbaka, eftersom en forward-fix bara ändrar schema framåt — inte
återskapar vad en tidigare sats redan skrivit över. PITR är avstängt av
kostnadsskäl och Supabase branching utvärderades och avfärdades som ersättning
(en branch replayar migrationer mot en tom/seedad databas, den håller aldrig
prods egna rader) — se REL-04 för hela resonemanget. Den här övningen
verifierar att `scripts/ops/snapshot-prod-db.sh` och
`scripts/ops/restore-prod-db.sh` faktiskt fungerar, **innan** de behövs under
en incident.

**Kör aldrig detta mot den riktiga prod-databasen.** Övningen tar en snapshot
av prod (läsning, ofarligt) men återställer alltid till lokal stack eller en
Supabase-branch — aldrig tillbaka till prod. `restore-prod-db.sh` vägrar
själv ett mål som innehåller prods projekt-ref (`rauvaxuypujbeintnnoe`), utan
någon override-flagga.

- [ ] Förutsättningar: Docker igång, `op` inloggad, fältet
      `db connection string` finns på 1Password-posten
      `Supabase Sports Event Manager prod` (Session pooler-strängen från
      prod-projektets Dashboard → Connect — läggs in manuellt, scriptet
      gissar aldrig på den).
- [ ] Ta en riktig snapshot av prod: `scripts/ops/snapshot-prod-db.sh 9999`
      (ett testnummer som inte kolliderar med en riktig migration — se
      `Migration guards`-jobbet i `quality.yml` för varför
      kollisioner är farliga). Notera blob-namnet som skrivs ut på slutet.
- [ ] Verifiera i Azure att blobben faktiskt landade:
      `az storage blob list --account-name sportsevtmgrprodsnaps --container-name db-snapshots --output table`
- [ ] Starta lokal stack: `supabase start` (eller `supabase db reset` om den
      redan är igång, för en ren baslinje).
- [ ] Hämta lokal stackens connection string:
      `supabase status -o json | python3 -c "import json,sys; print(json.load(sys.stdin)['DB_URL'])"`
- [ ] Återställ snapshotten till lokal stack:
      `scripts/ops/restore-prod-db.sh <blob-namn-från-steg-2> "<lokal-DB_URL>"`
      — bekräfta med `restore` när scriptet frågar.
- [ ] Verifiera att datan faktiskt kom med, inte bara att kommandot exit-ade 0:
      räkna rader i minst en tabell med känt innehåll (t.ex.
      `select count(*) from tenants;`) och jämför mot vad du vet finns i prod.
- [ ] Testa guarden: försök köra
      `scripts/ops/restore-prod-db.sh <blob-namn> "postgresql://x:x@db.rauvaxuypujbeintnnoe.supabase.co:5432/postgres"`
      och bekräfta att scriptet vägrar direkt, innan någon lösenordsprompt ens
      visas.
- [ ] Ta tid på hela kedjan (snapshot → nedladdning → restore → verifiering).
- [ ] Skriv upp i loggen: vad tog tid, vad saknade dokumentation, och om
      1Password-fältet redan fanns eller behövde läggas till för första
      gången.

**Kör igenom hela Del 5 minst en gång från Git Bash på Windows (Eduardo).**
Båda scripten sätter `MSYS2_ARG_CONV_EXCL="*"` när de upptäcker `MSYSTEM`
(samma riskklass som F-MNT-18 — Git Bashs MSYS-runtime konverterar
`/`-inledda argument till Windows-sökvägar innan de når `az`/`op`, som är
riktiga Windows-binärer). Det skyddet är skrivet men **inte verifierat mot
en riktig Git Bash-miljö** — bara resonerat fram från samma mönster som
`set-probes.sh`. Om en nedladdad snapshot eller en restore ser konstig ut på
Windows: misstänk tyst path-conversion först, jämför mot en körning från WSL2
eller macOS, innan datan i sig antas vara trasig.

Det som ska komma ut av övningen: att den som faktiskt behöver göra detta
under en incident inte gör det för första gången då.

### Körning 2026-09-07 — Del 5, första fullständiga genomkörningen

**PASS efter fyra fynd**, alla fixade i scripts/ops/restore-prod-db.sh under
samma session (macOS, Frida):

1. `roles.sql` mot `ALTER ROLE supabase_admin` — reserverad roll, ingen
   icke-superuser-anslutning kan ändra den. Fix: roller hoppas över som
   default (`--include-roles` för den som ändå behöver det, mot en riktig
   superuser-anslutning).
2. `schema.sql`s `ADD CONSTRAINT` kolliderade med redan-migrerat
   `public`-schema (samma fel oavsett om lokal stack precis startats om
   utan seed). Fix: `DROP SCHEMA public CASCADE` + `CREATE SCHEMA public`
   före restore.
3. `data.sql`s `COPY` in i `storage.buckets` kolliderade med `logos`-raden
   — roten är att **migration 0015 gör en INSERT direkt**, inte bara DDL,
   så _varje_ miljö som kört migrationssviten redan har raden. Fix:
   `TRUNCATE storage.buckets CASCADE` riktat mot den enda tabellen, innan
   restore.
4. `data.sql`s `COPY` in i `storage.buckets_vectors` gav "permission
   denied" — även ett superuser-`GRANT` gav tyst "no privileges were
   granted". Root cause ej vidare utredd (skulle kräva att gräva i
   Supabases egna platform-migrationer). Bekräftat 0 rader i
   `buckets_vectors`/`vector_indexes` på prod (ingen vector-search-
   användning), så COPY-blocken för de två tabellerna stryks ur
   `data.sql` med `sed` innan restore körs.

Efter fix 1–4: full kedja (snapshot → guard-vägran mot prod-mål → restore
mot lokal stack → radräkning) **PASS**. Verifierat: `tenants` 5, `events` 5,
`officials` 25 — matchar prod exakt vid mättillfället.

**Vad som saknade dokumentation:** att `data.sql`/`schema.sql` är byggda
för att restoreras mot en helt tom databas (Supabases egen guide antar en
aldrig-körd self-hosted instans), medan det enda praktiskt tillgängliga
testmålet (lokal stack) alltid redan kört migrationssviten — vilket i sig
introducerar kollisioner som inte går att undvika genom miljöval allena,
eftersom minst en av dem (migration 0015) kommer från DML i migrationen
själv, inte från seed-data.

**Säkerhetsincident under samma session:** ett felsökningskommando läckte
av misstag ut prods fullständiga DB-connection-string (inklusive lösenord)
i klartext. Lösenordet roterades direkt via Supabase Dashboard. Efter det:
allt hemlighetskänsligt output omdirigerades till fil och filtrerades
innan det visades.

---

## Del 6 — Rehearsal: återställ en riktig veckobackup (N9)

Del 5 övar snapshot-kedjan: `snapshot-prod-db.sh` → Blob → `restore-prod-db.sh`
→ lokal stack. Den kördes 2026-09-07 och blev PASS. Den här delen övar det Del
5 **inte** täcker:

| Vad                           | Del 5        | Del 6                         |
| ----------------------------- | ------------ | ----------------------------- |
| Vem skapade filen             | du, manuellt | ett schemalagt jobb, obevakat |
| Hur gammal är den             | sekunder     | upp till sju dagar            |
| Vet du vilken fil som är rätt | ja, den enda | nej — fyra roterande slottar  |
| Supabase dashboard-backup     | nej          | ja, steg B                    |

Skillnaden som gör det värt en egen övning: under en incident vet du inte
vilken av `weekly-slot-0..3.tar.gz` som är rätt, och den frågan går inte att
öva genom att återställa en fil du nyss skapat själv.

**Samma GDPR-regel som resten av dokumentet.** En veckobackup innehåller prods
riktiga telefonnummer. Den får återställas till **lokal stack** — aldrig till
dev-molnet, perf eller någon annan delad miljö, och aldrig tillbaka till prod.
Radera den lokala kopian när övningen är klar; det är en personuppgifts-
behandling som inte ska ligga kvar på disk.

**Rytm:** en gång före Viadal 2026, och därefter när backup-kedjan ändras.

### Steg A — hitta rätt slot utan att veta vilken

Poängen är att träna uppslaget, inte att få rätt svar snabbt.

Anslutningssträngen ligger i 1Password, **Work**-kontot: valvet "Viadal Event
Manager", posten "Azure Blob sportsevtmgrprodsnaps", fältet password. Hela
anslutningssträngen ligger i det fältet. Hämtas med `op read` enligt
[backup-and-restore.md §4b](../ops/backup-and-restore.md), eller kopieras för hand.

- [ ] Lista slottarna med datum:
      `az storage blob list --connection-string "$BLOB_CONN_STR" --container-name db-snapshots --prefix weekly-slot --query "[].{name:name, modified:properties.lastModified}" -o table`
      PowerShell, med strängen inklistrad (behåll citattecknen, strängen innehåller `;`):
      `az storage blob list --connection-string "passwordhere" --container-name db-snapshots --prefix weekly-slot --query "[].{name:name, modified:properties.lastModified}" -o table`
- [ ] Läs metadatan på den du tror är nyast och bekräfta ISO-veckan:
      `az storage blob metadata show --connection-string "$BLOB_CONN_STR" --container-name db-snapshots --name weekly-slot-N.tar.gz`
      PowerShell:
      `az storage blob metadata show --connection-string "passwordhere" --container-name db-snapshots --name weekly-slot-N.tar.gz`
- [ ] **Skriv ner hur lång tid det tog att bli säker.** Om det tog mer än en
      minut är namngivningen eller runbooken otydlig, och det är ett fynd.

### Steg B — Supabase dashboard-backupen

Aldrig övad. Det är den väg som används vid en vanlig dataförlust inom sju
dagar, alltså den mest sannolika av alla.

- [ ] Öppna prod-projektets Backups-sida och notera vad som faktiskt finns:
      hur många, vilka datum, och om något ser ut att saknas.
- [ ] **Återställ inte.** Supabase restore skriver över hela prod och går inte
      att avbryta. Den här punkten är en läsövning: kan du, utan att fråga
      någon, säga vilken backup du skulle valt och vad du förlorar genom att
      välja den?
- [ ] Notera om sidan visar något som motsäger `docs/ops/backup-and-restore.md`
      §3 — retention, frekvens, eller att PITR är av.

### Steg C — återställ veckobackupen mot lokal stack

- [ ] `supabase db reset` för en ren baslinje.
- [ ] Hämta lokal connection string:
      `supabase status -o json | python3 -c "import json,sys; print(json.load(sys.stdin)['DB_URL'])"`
- [ ] Ladda ner och återställ slotten:
      `scripts/ops/restore-prod-db.sh weekly-slot-N.tar.gz "<lokal-DB_URL>"`
- [ ] **Förvänta dig samma fyra kollisioner som Del 5 hittade** (reserverade
      roller, `public`-schemat, `storage.buckets` från migration 0015,
      `buckets_vectors`-grants). De är fixade i skriptet — men om någon av dem
      kommer tillbaka är det ett verkligt fynd, inte en känd olägenhet.

### Steg D — verifiera att datan faktiskt kom med

Att kommandot exit-ade 0 betyder ingenting.

- [ ] `select count(*) from tenants;` — förväntat 3 (verifierat 2026-10-15).
      Del 5 såg 5 i september; en minskning är inte nödvändigtvis fel, men om
      siffran förvånar dig: kontrollera mot prod innan du antar att backupen
      är trasig.
- [ ] `select count(*) from assignments;` och `select max(timeslot_start) from assignments;`
      — den senare visar hur gammal backupen är i praktiken, vilket är det tal
      som spelar roll vid en riktig återställning.
- [ ] Minst en rad med känt innehåll öppnad och läst, inte bara räknad.

### Steg E — städa

- [ ] `supabase db reset` — den lokala kopian av prods persondata ska inte
      ligga kvar efter övningen.
- [ ] Radera den nedladdade `.tar.gz`-filen.

### Vad som ska skrivas upp

- Total tid från "något är fel" till "verifierad data i en databas".
- Vilket steg som tog längst tid, och om det var väntat.
- Allt i `docs/ops/backup-and-restore.md` som visade sig fel, otydligt eller
  saknas. Runbooken är skriven av någon som inte hade gjort det här — den
  här övningen är första gången den möter verkligheten.
- Om du behövde fråga någon, eller leta i kod, för att komma vidare. Varje
  sådant tillfälle är något som saknas i runbooken.

---

## Logg

Datum, vem som körde, och vad som kom ut av del 3. Fyll på nedåt.

| Datum      | Vem            | Del 1                                                                                | Del 2                                                          | Del 3: tid till fix                               | Vad som saknade dokumentation                                                                                                                                                                                                                                                       |
| ---------- | -------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-26 | Frida          | **FAIL** — se fynden nedan                                                           | ej körd än                                                     | ej körd än                                        | CLI:n låg kvar länkad mot prod från förra sessionen. Rutinen bör börja med att verifiera länkning, inte anta dev.                                                                                                                                                                   |
| 2026-08-27 | Frida          | **PASS mot prod** — 17 statements kvar, inga fynd                                    | **PASS med två fynd**                                          | **Kunde inte köras** — se F-REL-10                | Att `db push` matchar på nummer och inte innehåll, och därför kan rapportera framgång utan att göra något. Ledde till att Del 0 skrevs.                                                                                                                                             |
| 2026-08-27 | Frida          | (ej omkörd — PASS ovan gäller)                                                       | (ej omkörd)                                                    | **PASS — 28 s** (apply + verifiera, se förbehåll) | Att lokal stack saknar plattformens grants och därför inte har någon grön baslinje. Att `next dev` vägrar en andra instans i samma katalog oavsett port, och att `.env.local` pekar mot dev-molnet — både för Supabase och för `SENTRY_DSN`, så övningens fel hamnade i dev-Sentry. |
| 2026-10-29 | Frida (Claude) | **PASS mot prod** — diffen är exakt de 14 väntande N23-migrationerna + känt `pg_net` | **PASS efter tre header-fynd** — hela N23-rollbacken, se nedan | ej körd                                           | Att en `restore … from migration X` i en Rollback-rad inte tar med ägare och grants när funktionen skapas på nytt. Att hänvisningen måste peka på den _senaste_ definitionen före releasen, inte den som var aktuell när headern skrevs.                                            |

### Körning 2026-08-26 — Del 1 resultat

`db reset` **PASS**: alla 32 migrationer replayade rent från noll mot lokal
stack. Sviten är internt konsistent.

`db diff --linked --schema public` mot prod: **inte tom.** 184 statements,
varav 164 grants. Fyra fynd:

1. **`events.category_type` finns kvar i både dev och prod** trots att `0008`
   kör `ALTER TABLE events DROP COLUMN IF EXISTS category_type` — och `0008`
   **är** registrerad i `supabase_migrations.schema_migrations`. Läcker in i
   `src/types/database.ts` (3 rader) eftersom `npm run db:types` genererar från
   dev. Ingen appkod läser den. **Detta upphäver premissen i F-REL-08:**
   kolumnen droppades aldrig i praktiken, så inget data kunde gå förlorat.
   Slutsatsen står, skälet ändras. → F-REL-09, orsak fastställd 2026-08-27.
2. **`pg_net` ligger i `public`-schemat i prod.** `0029` skapar extensionen utan
   `with schema`, så placeringen blev plattformens default. Supabase
   rekommenderar `extensions`. Ingen funktionell påverkan i dag. **Fortfarande
   öppen.**
3. **164 grant-rader** för `anon` / `authenticated` / `service_role` på i stort
   sett varje tabell. Supabases automatiska default-grants, som
   migrationsfilerna aldrig deklarerar — förväntat brus, inte drift. Värt att
   veta ändå: `anon` har `insert`/`update`/`delete` på allt, så **RLS är det
   enda som skyddar**, aldrig grants. Jämför SEC-03/ADR-0001.
4. `remove_official` och `anonymize_inactive_users` — signatur, security definer
   och search_path stämmer exakt med `0025` / `0029`. Bara textnormalisering av
   funktionskroppen skiljer. **Ingen funktionell drift.**

### Körning 2026-08-27 — orsaken till fynd 1

Fynd 1 var inte manuell återskapning. `db push` av migrationen som skulle
droppa kolumnen svarade **"Remote database is up to date" och applicerade
ingenting** — filen hette `0033`, ett nummer som kollegans
`0033_save_assignments_batch_rpc` (PERF-02) redan hade i dev:s ledger. `db push`
matchar på versionsnummer, aldrig på filinnehåll.

Samma mekanism förklarar med stor sannolikhet `0008`: numret var upptaget,
pushen tyst, `DROP COLUMN` aldrig utförd. Kolumnen återuppstod inte — den
försvann aldrig. Att `src/types/database.ts` fick tillbaka raderna 2026-08-18 i
en orelaterad commit följer också av detta: `db:types` läser dev, där kolumnen
alltid funnits.

Omdöpt till `0034`, pushad till dev och **verifierad mot
`information_schema`** — inte mot pushens utdata. Kolumnen är borta på dev;
`src/types/database.ts` tappade de tre raderna, `tsc --noEmit` rent. Prod
avvaktar: dess ledger står på 0032, så en push där applicerar även kollegans 0033.

Del 0 i detta dokument skrevs som direkt följd.

**Prod klar samma dag.** `0033` (kollegans PERF-02-RPC, godkänd av hen för
prod) och `0034` pushade tillsammans — prods ledger stod på 0032, så båda
saknades. `--dry-run` först, som listade exakt dessa två och inget annat.

Verifierat **mot prods schema**, inte mot pushens utdata:

| Kontroll                          | Förväntat | Faktiskt |
| --------------------------------- | --------- | -------- |
| `events.category_type` finns      | 0         | 0        |
| `save_assignments_batch` finns    | 1         | 1        |
| Ledger senaste                    | 0034      | 0034     |
| Events kvar                       | 5         | 5        |
| `event_stages.race_type = 'time'` | 2         | 2        |

Snapshot före push (alla fem prod-event höll `category_type = 'distance'`,
alltså 0006:s default — värdet var aldrig medvetet satt) togs enligt Del 0:s
krav för `destructive`.

**`db diff --linked` mot prod efter push: 17 icke-grant statements, noll
`category_type`-rader** — ned från 184 vid onsdagens körning. De 17 är de två
redan kända icke-fynden: `pg_net` i `public` (fynd 2, **fortfarande öppen**)
och Postgres egen normalisering av `anonymize_inactive_users` /
`remove_official`. **Del 1 är därmed PASS mot prod:** migrationssviten beskriver
prods schema, vilket är MNT-07:s "clean database build compared against
production schema".

### Körning 2026-08-27 — Del 2 resultat

Objekt: `0033_save_assignments_batch_rpc.sql`, enda migrationen med
`Forward-fix: additive` — och den första som skrevs under konventionen, alltså
precis den man vill testa först.

**Headern höll, båda raderna:**

- `Rollback:`-SQL:en kördes ordagrant och fungerade — funktionen fanns (1),
  `DROP FUNCTION`, funktionen borta (0). Ingen felstavad signatur, inget
  saknat argument. Efter `db reset` är den tillbaka.
- `Blast:`-raden lovade PostgREST 404 på varje schemaläggnings-save. Verifierat
  med ett direktanrop mot den droppade RPC:n: **HTTP 404, `PGRST202`**. Stämmer
  exakt.

**Fynd 1 — dokumentationsfel i denna rutin (rättat ovan).** Steget sa
"`npm run seed:dev` mot den lokala stacken", men skriptet läser hårdkodat
`.env.local` och gick mot dev-molnet. Det räddades bara av att
tenant `seed-klubben` redan fanns där, annars hade övningen skrivit testdata i
dev. Kräver env-override, vilket nu står i steget.

**Fynd 2 — lokal build ≠ prod, trots att alla migrationer replayas rent.**
`service_role`, `anon` och `authenticated` har på en ren lokal build bara
`REFERENCES/TRIGGER/TRUNCATE` på `public.tenants` — **ingen
SELECT/INSERT/UPDATE/DELETE**. Seed-skriptet failar därför med `42501
permission denied for table tenants` mot lokal stack, medan samma skript
fungerar mot dev och prod. Skillnaden är Supabase-plattformens default-grants,
som ingen migration deklarerar.

Detta är samma sak som fynd 3 i onsdagens diff, men konsekvensen är större än
"brus": **Del 1 mäter schemat, inte behörigheterna.** Tabeller, kolumner,
constraints och funktioner stämmer mot prod — grants gör det inte, och de
filtrerades bort ur diffen med `^grant `. Filtret är fortfarande rätt för att
hitta drift, men en grön Del 1 betyder inte att lokal stack beter sig som prod.
Del 2 hittade alltså något Del 1 inte kan se.

Öppen fråga vid tillfället: ska en migration deklarera de grants appen faktiskt
behöver, så att lokal build blir körbar utan plattformens hjälp? Det gör lokal
utveckling förutsägbar, men lägger till rader som duplicerar något Supabase
redan gör i dev och prod.

**Löst 2026-08-27 — `supabase/seed.sql`.** Varken sessionsgrant eller migration.
`config.toml` hade redan `[db.seed] enabled = true` med
`sql_paths = ["./seed.sql"]`, men filen fanns inte — mekanismen var konfigurerad
och oanvänd. `supabase db push` applicerar aldrig seed-filer och `[db.seed]` läses
bara av `db reset`, så filen kan inte nå dev eller prod. Trello-kortets beslut
(migrationssviten ska inte deklarera plattformens privilegier) bevaras alltså,
samtidigt som det manuella steget efter varje reset försvinner.

Uppskattningen "100+ rader" ovan var för hög: verklig inventering är **15
tabeller, 0 vyer, 0 sekvenser** — alla PK är `uuid`/`gen_random_uuid()`. Filen
blev ~30 rader SQL.

Två saker filen medvetet inte gör, båda kommenterade i den:

- **Inget `grant on all tables`** — det skulle grantea `rate_limit_hits` och
  `sms_queue` och tyst upphäva REVOKE:arna i 0026/0030. Tabellerna räknas upp
  explicit istället, så deny-listen aldrig bryts.
- **Inget `grant on all routines`** — det skulle återexponera
  `check_rate_limit`, `release_rate_limit`, `get_last_sign_in_at`,
  `anonymize_inactive_users` och `claim_sms_queue_batch` för `anon`.
  Funktionsprivilegier rörs inte alls; alla 14 har redan smala grants i sina
  egna migrationer.

Verifierat efter `db reset` på **CLI 2.115.0**, dvs den version som _inte_
levererar plattform-grants: 13 tabeller × 3 roller med full DML,
`rate_limit_hits` endast `service_role`, `sms_queue` service_role full +
authenticated INSERT. `anon` nekas `42501` på båda deny-list-tabellerna men får
`200 []` på `tenants` — grant finns, RLS ger noll rader, precis som avsett.
**Hela integrationssviten är grön: 95/95.**

Det sista är det egentliga utfallet: F-MNT-09 dokumenterade att alla 10 testfiler
failade på 2.115.0 och passerade på 2.95.4. CI:s grönhet berodde alltså på en
pinnad CLI-version snarare än på något i repot. Med `seed.sql` gör den inte
längre det, och pinnen i `quality.yml` är ett vanligt reproducerbarhetsval igen.

Samma lucka blockerade även PERF-01:s baslinjemätning — `npm run seed:perf`
failade med `42501` på exakt samma sätt. Den kör nu utan manuella steg.

### Körning 2026-08-27 — Del 3 kunde inte köras

Startläget sattes upp: en medvetet dålig migration som döper om
`event_stages.venue` → `location`, applicerad mot lokal stack. Brottet
verifierades på API-nivå — PostgREST svarar **`HTTP 400 / 42703`,
`column event_stages.venue does not exist`**.

**Appen visade ingenting.** Ingen krasch, inget felmeddelande, inget i Sentry.
Sidorna svarade 200 med tomma listor.

Orsaken är F-REL-10: läsvägarna destrukturerar bara `data`, aldrig `error`, och
coalescar sedan med `?? []`. En failad fråga blir därmed omöjlig att skilja från
en tom tabell. **15 läsningar i 9 filer**, verifierade individuellt — inklusive
hela admin-ytan (dashboard, event, officials, workstations ×2, communication,
scheduling ×3). En andra, mildare klass följs av `if (!x) notFound()`; de failar
högt men med vilseledande 404.

Övningen är därmed **blockerad på F-REL-10**, inte bara ej utförd. Del 3 kräver
per konstruktion att man kan bekräfta att appen går sönder på det sätt
`Blast:`-raden förutsade — och för de flesta läsvägar går det inte att bekräfta
något alls.

Två fynd som gäller oavsett:

1. **`supabase db push` finns inte för lokal stack.** Rutinen sa så; det är fel.
   `db push` går alltid mot det länkade remote-projektet. Lokalt applicerar man
   via `db reset`, vilket betyder att varje iteration kostar en full replay av
   hela sviten — en reell faktor i återhämtningstid som rutinen inte nämnde.
   Rättat i stegen ovan.
2. **Att välja brott är inte trivialt.** Instruktionens eget exempel ("byt namn
   på en kolumn en server action läser") pekar mot en väg som visade sig vara
   osynlig. Stegen anger nu att man ska välja en skrivväg eller en RPC tills
   F-REL-10 är åtgärdad.

### Körning 2026-08-27 (eftermiddag) — Del 3 genomförd, PASS

Kördes om efter att F-REL-10 stängdes i PR #76 (`08fc115`). **Samma brott som
blockerade förmiddagens körning valdes med avsikt** — `event_stages.venue` →
`location` — just för att det är den enda chansen att regressionstesta #76 mot
det fall som tidigare var osynligt.

**Resultat: appen larmar nu.**

| Yta                                  | Före #76       | Nu      |
| ------------------------------------ | -------------- | ------- |
| `admin/event` (läser `venue`)        | 200, tom lista | **500** |
| `event-info` (läser `venue`)         | 200, tom lista | **500** |
| `admin/dashboard` (läser ej `venue`) | 200            | 200     |

Serverloggen innehåller den faktiska felkoden — `42703, column
event_stages.venue does not exist` — och inget av felet läcker till klientens
HTML. Blast-radien matchar `Blast:`-raden exakt: bara de sidor som namnger den
omdöpta kolumnen går sönder.

**Tid till fix: 28 sekunder** (13:22:27 → 13:22:55). Forward-fixen var en
idempotent `alter table ... rename column` bakom en
`information_schema`-kontroll, så en omkörning mot en redan lagad databas är en
no-op. Ingen dataförlust: värdet `'Stora Torget'` överlevde båda namnbytena.

**Förbehåll om siffran.** 28 s mäter _applicera och verifiera_, inte "tid till
fix i prod". Diagnosen var redan gjord, stacken var varm, och brottet var
skrivet av samma person som lagade det. I en verklig incident dominerar
diagnostiden — och varje lokal iteration kostar en full `db reset`-replay av
hela sviten. Nästa körning bör låta någon annan välja brottet för att få en
siffra som betyder något.

**Svaren på övningens tre frågor:**

1. _Tid från trasig till pushad fix:_ 28 s lokalt för själva fixen. Inte pushad
   till prod — övningen kräver det inte, och en `db push` hade applicerat en
   medvetet trasig migration.
2. _Vilka steg saknade dokumentation:_ grants-baslinjen och dev-server-konflikten,
   båda nedan.
3. _Går fixen att göra utan lokal stack uppe?_ **Nej.** `db diff` behöver
   Docker för shadow-schemat, `db reset` är enda lokala appliceringsvägen, och
   utan lokal stack finns ingen plats att verifiera fixen innan prod. Det är en
   beroendekedja värd att känna till kl 22 en lördag: Docker måste upp först.

Tre fynd:

1. **Lokal stack har ingen grön baslinje utan plattformens grants.** På en ren
   `db reset` svarade PostgREST `HTTP 403 / 42501 permission denied` på **alla
   15 tabeller** i `public` — `service_role` hade SELECT på noll av dem. Innan
   det åtgärdades gick det inte att skilja "min trasiga migration" från "grants
   saknas", vilket gör hela övningen meningslös. Löstes i sessionen genom att ge
   DML på hela `public` till `anon`, `authenticated` och `service_role` via
   `psql -U postgres` (kommandot står i Del 3-stegen ovan) — **medvetet inte som
   migration**, det är beslutet på Trello-kortet "Grants: lokal build inte
   körbar utan plattformens defaults". Detta är samma rot som Del 2:s fynd 2 och
   onsdagens diff-fynd 3, men konsekvensen är större än där beskriven: det är
   inte bara seed som failar, utan varje anrop appens klienter gör. Grants
   nollställs vid varje `db reset` och måste sättas om.
2. **Övningen förorenade dev-Sentry, märkt som `production`.**
   `sentry.server.config.ts` läser `SENTRY_DSN` ur `.env.local`, och
   env-overriden gällde bara Supabase-variablerna — så den lokala servern
   rapporterade till `viadal-event-dev` som vilken deploy som helst. Två
   `42703`-events landade där, på `/schedule` och `/event-info`.

   Två saker gjorde dem svåra att avskriva. Dels var `environment` satt till
   **`production`** och inte `development`: `SENTRY_ENVIRONMENT` finns inte
   lokalt, och fallbacken `NODE_ENV` rapporteras som `production` av
   `next dev` med Turbopack i denna kodväg. Dels kom de inte från brottet utan
   från en **öppen flik som RSC-prefetchade under `db reset`** — felet var
   `column assignments.timeslot_start does not exist`, en kolumn som finns både
   före och efter övningen, vilket lät som riktig schemadrift i dev.

   Båda lästes först felaktigt som ett verkligt fynd. Det som avgjorde var
   eventets `url` (`localhost:3100`), `server_name` (egna maskinen) och
   cookienamnet `sb-127-auth-token` — lokal stack, inte dev-molnet. Åtgärdat i
   stegen ovan: `SENTRY_DSN=` i overriden, och stäng servern före `db reset`.

   **Två positiva bifynd:** #76 rapporterar till Sentry som avsett — felen kom
   in som `Unhandled`, vilket är precis vad F-REL-10 saknade. Och
   `sendDefaultPii: false` höll: cookien var `[Filtered]` och inga
   telefonnummer eller namn fanns i eventet, vilket är kravet under SEC-09.

3. **`next dev` vägrar en andra instans i samma katalog, oavsett port.** Felet
   är "Another next dev server is already running" även med `-p 3100`, så en
   redan körande server måste stoppas. Den som redan kör läser `.env.local`,
   som pekar mot **dev-molnet** — kör man Del 3 mot den testar man fel databas
   och brottet syns aldrig. Env-override krävs vid start:
   `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` plus lokal `ANON_KEY` och
   `SERVICE_ROLE_KEY` från `supabase status -o json`.

**Uppsättning som fungerade** (för nästa körning): minimal data via
`psql -U postgres` istället för `npm run seed:dev` — en `tenants`-rad, ett
`events`, ett `event_stages` med `venue` satt, plus en `user_roles`-rad som gör
testanvändaren `tenant_admin`. Inloggning via test-OTP mot
`/auth/v1/verify` (`+46700000001` / `000000`, se `[auth.sms.test_otp]` i
`supabase/config.toml`) ger en session utan Twilio; sessionen packas till en
`sb-127-auth-token`-cookie som `base64-`-prefixad JSON för att nå sidorna med
curl. Den vägen kringgår både grants-problemet och behovet av en webbläsare.

**Den trasiga migrationen och forward-fixen låg i scratchpad, aldrig i
`supabase/migrations/`.** Det är med avsikt: en medvetet trasig migration i
repot riskerar att följa med en commit eller en `db push`. `db reset` städar
den, och `git status` var ren efteråt.

### Körning 2026-10-19 — Del 6 genomförd, PASS efter ett fynd

Första körningen av Del 6. Återställde `weekly-slot-3.tar.gz` (ISO-vecka 43,
`capturedat` 2026-10-19T11:33:15Z — backup-jobbets första riktiga körning) mot
lokal stack.

**Resultat: PASS, men inte vid första försöket.** Skriptet failade reproducerbart
tills en saknad grant lades till. Se fynd 1.

#### Fynd 1 (åtgärdat) — `restore-prod-db.sh` failar på `permission denied for schema public`

Femte kollisionen i samma familj som de fyra i skriptets header, och orsakad av
skriptets egen fix för kollision 1.

```
psql:.../schema.sql:805: ERROR:  permission denied for schema public
```

Rad 805 är `ALTER FUNCTION "public"."get_admin_dashboard_cached"(...) OWNER TO
"cache_rpc_reader";` — en av fem `OWNER TO cache_rpc_reader` i schema.sql.

**Orsak.** Sedan CVE-2018-1058-härdningen kräver Postgres att den _mottagande_
rollen har CREATE på schemat innan `ALTER ... OWNER TO` får flytta ägarskapet.
Migration 0050 ger den granten av exakt det skälet (och 0051:77 kommenterar att
den förutsätts finnas). Men skriptets `DROP SCHEMA public CASCADE` — fixen för
kollision 1 — tar granten med sig, och `schema.sql` återskapar den aldrig:
`pg_dump` dumpar objektägarskap, inte de schema-grants som gör ägarbytet lagligt.

Verifierat att det är CREATE som krävs, inte USAGE: med enbart USAGE failar
`ALTER ... OWNER TO` identiskt.

**Åtgärd.** Granten läggs tillbaka i samma transaktion som schemat återskapas:

```sql
DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;
GRANT USAGE, CREATE ON SCHEMA public TO cache_rpc_reader;
```

Efter fixen: exit 0, inga fel, reproducerat två gånger från ren `db reset`.

**Varför Del 5 inte hittade den.** Del 5 kördes 2026-09-07. Migration 0050 (som
inför `cache_rpc_reader` och grant:en) och 0054 (som lägger till
`get_admin_dashboard_cached`) fanns då ännu inte i den form som felar. Kollisionen
uppstod när cache-RPC:erna tillkom — den fanns alltså inte att hitta i september.
Det är ett argument för att köra om den här övningen när backup-kedjan _eller_
schemat ändras, inte bara backup-kedjan.

#### Fynd 2 (ej åtgärdat) — `$BLOB_CONN_STR` sägs aldrig var den kommer ifrån

Både Del 6 steg A och runbookens §4b använder `--connection-string "$BLOB_CONN_STR"`
som om variabeln vore satt. Ingenstans står var man får tag på den. Svaret ligger i
`restore-prod-db.sh:150`: 1Password, valvet "Viadal Event Manager", kontot
`extrapreneurab.1password.com` — alltså Work-kontot, inte Personal.

En operatör som följer runbooken ordagrant fastnar direkt. Föreslagen åtgärd: en
rad i §4b som visar `op read`-kommandot.

#### Fynd 3 (ej åtgärdat) — "There are always exactly four"

Runbookens §4b påstår att det alltid finns exakt fyra slottar. I dag finns **en**.
Påståendet beskriver steady state efter fyra veckors drift, men en operatör som
läser det under en incident och ser en slot drar slutsatsen att tre saknas och
att något är trasigt. Föreslagen åtgärd: skriv "upp till fyra; färre tills jobbet
körts fyra gånger".

#### Steg B — Supabase dashboard-backupen: GENOMFÖRD (läsövning)

Frida läste av Backups-sidan 2026-10-19. Ingen återställning gjordes — steget är
med avsikt en läsövning, eftersom en dashboard-restore skriver över hela prod och
inte går att avbryta.

**Vad sidan visade:**

| Vad            | Dashboarden                            | Runbookens §3 före övningen    |
| -------------- | -------------------------------------- | ------------------------------ |
| Antal backuper | 8 (12–19 okt)                          | "Retention: 7 days"            |
| Tid på dygnet  | 03:34–03:40 UTC, åtta nätter i rad     | "daily, automatic" (ingen tid) |
| PITR           | Av — bekräftat av Frida                | Av (REL-04)                    |
| Storage-objekt | **"Storage objects are not included"** | Nämndes inte alls              |

**Svaret på läsövningens fråga** — vilken backup skulle du valt, och vad kostar
den? Granulariteten är ett dygn: väljer du 19 okt förlorar du allt skrivet efter
03:36 samma morgon, väljer du 12 okt förlorar du en vecka. Det går att svara utan
att fråga någon, vilket var hela poängen med steget.

**Fynd 4 (åtgärdat) — Storage-filer finns inte i någon backup.** Databasbackupen
innehåller `storage.objects`-raderna, inte filerna de pekar på. Efter en
återställning blir raderade filer dinglande referenser (appen renderar trasig bild
i stället för ingen bild), och filer uppladdade efter backup-punkten blir
föräldralösa. Prod har 5 logotyper och 2 avatarer (verifierat 2026-10-19) — litet,
och allt är återuppladdningsbart av den som äger det, men det ska inte upptäckas
mitt i en incident där det ser ut som att återställningen misslyckades. Skrivet
till runbookens §4 steg 6 och §7.

**Åtgärdat samma dag:** veckobackup-jobbet laddar nu ner båda bucketarna via
Storage-API:t och lägger dem i samma arkiv som SQL:en, så en slot från vecka 44
är en komplett återställningspunkt. `restore-prod-db.sh` packar upp dem och
skriver ut upload-kommandona, men laddar medvetet inte upp själv — skriptets
hela säkerhetsmodell är att det bara skriver dit anroparen pekat det.

Walk-logiken testades mot lokal stack med tre filer i nästlade mappar, och
**första versionen hade en bugg**: `entries.txt` var en delad fil som skrevs
över av det rekursiva anropet mitt i att den yttre loopen läste den. Två av tre
filer försvann, med exit 0. Rättat till en `local`-variabel + here-string.
Värt att notera som mönster: en backup som tyst tar en delmängd är farligare än
en som failar.

**Fynd 5 (åtgärdat) — PITR-fliken bevisar ingenting.** Fliken "Point in time"
syns på sidan oavsett om tillägget är köpt. Att se den är alltså inte belägg för
att PITR är på. Förtydligat i §3 så att nästa person inte drar fel slutsats av
samma skärm.

**Noterat, ej åtgärdat:** åtta backuper listades där Pro-planen utlovar sju.
Troligen håller Supabase kvar den äldsta lite extra. §3 säger nu att 7 är det tal
man får förlita sig på och resten är en bonus som kan försvinna utan förvarning.

#### Steg A, C, D, E — genomförda

| Steg                | Resultat                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A — hitta rätt slot | 14 s. Metadatan (`isoweek`, `capturedat`, `source`) är entydig. Men uppslaget var inte övat på riktigt: det fanns bara en slot, så frågan "vilken av fyra?" gick inte att öva. Ta om när fyra finns.                                  |
| C — återställ       | 5–7 s efter fixen. Failade före den.                                                                                                                                                                                                  |
| D — verifiera       | `tenants=3`, `events=3`, `officials=26`, `assignments=43`. Rader lästa, inte bara räknade: Viadal 2026/professional, Micke testar/premium, Eddo testar/standard — stämmer med N22. `sms_usage` tom, väntat (N11 gick live samma dag). |
| E — städa           | `db reset` (26 telefonnummer borta), tar.gz och uppackat schema raderade, loggar kontrollerade: inga telefonnummer, ingen connection string.                                                                                          |

#### Det som ska skrivas upp

- **Total tid "något är fel" → verifierad data i en databas: ~7 sekunder** för
  själva körningen, men det förutsätter att man vet om fynd 1 och fynd 2. Utan
  dem fastnar man: först på var connection-stringen finns, sedan på en
  `permission denied` som inte säger något om orsaken.
- **Längst tid tog felsökningen av fynd 1**, och det var inte väntat. Felmeddelandet
  pekar på schemat, inte på den roll som saknar rättighet, så det leder fel.
- **Runbooken mötte verkligheten för första gången** och höll i allt utom de två
  punkter som står som fynd 2 och 3.
- **Backupens ålder i praktiken:** senaste `timeslot_start` i assignments är
  2026-08-07. Det säger inget om backupens färskhet här (Viadal-eventet ligger i
  augusti), så för den riktiga siffran: `capturedat` i blobbens metadata.

#### Konsekvens för N25

Den här övningen är precis det N25-kortet föreslog att man gör först. Den gav ett
konkret argument för kortets egen varning: om en per-tenant-restore hade byggts
innan någon kört Del 6, hade automationen ärvt fynd 1 och failat tyst i samma
ögonblick som den behövdes.

### Körning 2026-10-29 — Del 1 och Del 2 inför N23-releasen

Körd före prod-releasen av N23: 14 väntande migrationer, varav 11 replace eller
destructive. Prod-snapshot `20261028095200_pre-migration_2026-10-29T12-48-16Z.tar.gz`
togs samma dag.

**Del 1: PASS.** `db reset` replayade alla 113 migrationer rent.
`db diff --db-url <prod> --schema public` mot prod (via `op read`, utan att
länka om CLI:n, så att URL:en aldrig skrivs ut). Alla 70 objekt i diffen finns
i de 14 väntande N23-filerna. Det enda utöver dem är `pg_net` i `public`, som
är känt sedan 2026-08-26. Ingen drift.

**Del 2, anpassad: hela N23-rollbacken i stället för en enskild additive.**
Alla 14 Rollback-rader sattes ihop till ett skript, baklänges. Delar som "återställ
från migration X" hämtades ordagrant ur X. Skriptet kördes i en transaktion mot
lokal stack med `seed:dev`-data. Facit var inte "inga fel" utan att resultatet
ska vara _identiskt med prods nuvarande schema_, jämfört med
`supabase db dump -s public` från båda. Första körningen gick igenom utan fel
men gav tre fynd i headrarna:

1. **Säkerhet: `20261028140031` och `20261028142912`.** De återskapade
   `get_admin_dashboard_cached(uuid)`, `get_admin_event_cached(uuid)` och
   `get_event_info_cached(uuid)` saknade sina privilegierader, eftersom källfilerna
   bara byter kropp. Nyskapade fick de plattformens standard: ägare `postgres`
   och EXECUTE för `anon` och `authenticated`. Alla tre är SECURITY DEFINER och
   tar `p_tenant_id`, så en rollback enligt headern hade gett vem som helst med
   anon-nyckeln läsrätt till vilken tenants dashboard, event och eventinfo som
   helst. Rättat: explicita `revoke`/`grant`/`owner to cache_rpc_reader` i båda
   headrarna.
2. **`20261028142912` pekade på fel källa.** Headern angav `20260929153848`, men
   `20261013093537` definierade om `get_event_info_cached` senare (`results_url`).
   Rättat.
3. **`20261029085340` lämnade `archive_lock_event_of(jsonb)` kvar.** Rättat. Dessutom
   rättades policy-hänvisningen i `20261029090324`: den nämnde en fil som inte
   finns (`0004_fix_rls_policies.sql`), och fem av elva policyer definierades
   senast i `0005`, `0007` och `20260930084957`.

Andra körningen, mot de rättade headrarna, från ren `db reset`: rollbacken gick
igenom på under en sekund, och diffen mot prod var en enda rad, kolumnkommentaren
på `events.status` (kosmetisk, inte återställd).

**Lärdom:** att en rollback "går igenom utan fel" bevisar nästan ingenting. Fynd 1
gick igenom utan fel och var det allvarligaste. Jämför resultatet mot
målschemat, inte mot exit-koden.

### Körning 2026-11-16 — Del 6 steg A omtagen (N25), FAIL: två slottar saknas

Omtagen eftersom N25-kortet kräver att "vilken av fyra slottar är aktuell" övas
med fyra slottar innan något byggs. Vecka 47, så v43–v46 borde finnas.

**Steg A: 9 s, inklusive `op read`.** Men det fanns bara två slottar:

| Slot | `isoweek` | `capturedat`         | Förväntat         |
| ---- | --------- | -------------------- | ----------------- |
| 0    | 44        | 2026-11-01T10:37:35Z | ok                |
| 1    | —         | `BlobNotFound`       | v45, 2026-11-08   |
| 2    | —         | `BlobNotFound`       | v46, 2026-11-15   |
| 3    | 43        | 2026-10-25T08:33:11Z | ok (utan Storage) |

Den nyaste backupen var alltså 15 dagar gammal, och ingen visste om det.

**Fynd 1 (åtgärdat) — veckojobbet hade failat två söndagar i rad.** Båda
failade på `supabase/setup-cli` med `version: latest`, som enda workflow i
repot:

- 2026-11-08: HTTP 504 när releasen skulle hämtas. Tillfälligt fel, men bara
  `latest` behöver slå upp releasen över nätet på varje körning.
- 2026-11-15: `latest` hade blivit CLI v3, som vägrar `[inbucket]` i
  `supabase/config.toml` ("no longer supported. Use [local_smtp] instead").
  Det skulle ha failat varje söndag tills någon märkte det.

Åtgärd: pinnad till 2.116.0, samma version som `quality.yml` och
deploy-workflowsen. Byte till CLI v3 blir en egen ändring för alla workflows
samtidigt, med `config.toml` migrerad.

**Fynd 2 (ej åtgärdat) — felet syntes ingenstans.** Runbookens §7 sa redan att
inget larmar på ett failat veckojobb, och att GitHubs mejl är den enda
signalen. Nu är det bekräftat i praktiken: två failade körningar på 15 dagar,
upptäckta av en övning och inte av ett larm. En slot som saknas ser ut precis
som en slot som aldrig hunnit skrivas. Det är samma skillnad som fynd 3 från
2026-10-19 varnade för, fast åt andra hållet.

**Konsekvens för N25.** Att välja rätt slot är inte bara att jämföra fyra
`capturedat`. Automationen måste också visa _hur gammal den nyaste slotten är_
och säga till när en vecka saknas. Annars väljer den tryggt "den nyaste" utan
att någon ser att den är två veckor gammal. Fyra slottar finns tidigast efter
körningen söndag 2026-12-13 (v50 → slot 2). Steg A tas om först då.

### Körning 2026-12-15 — Del 6 steg A omtagen (N94), PASS

Omtagen enligt N94, nu när fyra slottar finns. Körd av Eddo på Windows
(PowerShell). Samtidigt acceptanstest av det N25 levererade: System admin →
Backups och restore-förhandsvisningen.

**Steg 0: veckojobbet.** Körningarna 2026-11-29, 2026-12-06 och 2026-12-13 är
gröna (`weekly-db-backup.yml`, schemalagda). Inget missat sedan fixen i PR #394.

**Steg A: slottarna i Azure.**

| Slot | Senast ändrad (UTC) | Vecka |
| ---- | ------------------- | ----- |
| 0    | 2026-11-29 12:09:04 | 48    |
| 1    | 2026-12-06 12:10:01 | 49    |
| 2    | 2026-12-13 03:33:49 | 50    |
| 3    | 2026-11-22 11:38:32 | 47    |

Metadata på slot 2: `isoweek` 50, `capturedat` 2026-12-13T03:33:48Z, `source`
weekly-db-backup. Den nyaste var 2,2 dagar gammal. Precis det förväntade:
sedan B23 räknas slotten som löpande veckor + 3 mod 4, inte ISO-vecka mod 4,
men för 2026 ger båda samma slot.

**Tid.** Själva uppslaget tog sekunder när kommandot väl var rätt. Att få fram
ett kommando som gick att köra tog flera minuter. Det är fyndet nedan.

**Backups-sidan i prod** visar "Complete", nyaste backup 2,2 dagar, och samma
fyra veckor, slottar och tider som Azure, på minuten.

**Restore-förhandsvisningar:**

- micke-testar: öppnas och visar antal per tabell.
- Eddo testar: öppnas och visar "No differences" (slot 0, v48, gjord ca
  2026-12-01). Ett giltigt resultat, inget fel. Den är gjord före N86, så
  `task_items`-tabellerna finns inte i dess tabellista; en ny körning tar med dem.
- Viadal (den riktiga kunden): ingen förhandsvisning har någonsin körts.

**Fynd 1 (åtgärdat i samma PR) — kommandona fungerade inte i PowerShell.**
Steg A och runbooken gav bara bash: `export BLOB_CONN_STR=...` och
`"$BLOB_CONN_STR"`. I PowerShell finns inte `export`, och variabeln måste
skrivas `$env:BLOB_CONN_STR`. Steg A sa inte heller var strängen finns.
Åtgärd: steg A pekar på 1Password-posten och har en PowerShell-rad med
strängen inklistrad; runbooken §4b har PowerShell-varianten.

**Fynd 2 (ej åtgärdat, egen diskussion) — Viadal har ingen
förhandsvisning.** N68 ska skriva över riktiga tenants. Förhandsvisningen för
den enda riktiga kunden har aldrig körts, så ingen har sett hur stor en
återställning av Viadal skulle vara. Blockerar inte N94.
