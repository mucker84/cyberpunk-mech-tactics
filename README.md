# NEON HEX — Cyberpunk Mech Tactics

Tahová 2.5D izometrická kyberpunková strategie s mechy ve virtuální síti (HTML5 Canvas + čistý ES Module JS, datově řízená JSON architektura).

![Koncept kyberpunkové mech strategie](assets/concept.jpg)

## Hlavní prvky
- **4 třídy jednotek** (`data/units.json`): `AEGIS-7` (těžký štít), `ARACHNID-X` (pavoučí minomet), `SPECTRE-9` (rail-laser odstřelovač), `VECTOR-D` (létající hackovací dron).
- **Taktika:** hexová mřížka s výškovými úrovněmi (`+25 % DMG` z výšky), holografické kryty (`-30 % DMG`), EMP narušení štítů a AP, oblouková minometná palba, hackování 3 síťových uzlů (6 Data bodů = vítězství).
- **3 herní režimy:**
  - **Solo vs. AI** — taktická AI hodnotí hackování uzlů, výšku, krytí a dorážení cílů.
  - **Lokální 1v1 (Hot-Seat)** — střídání tahů na jednom zařízení.
  - **Online 1v1 (Místnost)** — Vercel Serverless API (`api/room.mjs`) nad sdíleným Upstash Redis (`cmt:` prefix, Lua CAS revize, `actionId` idempotence). Při lokálním spuštění bez backendu funguje automatický **Tab-Sync** přes `BroadcastChannel` + `localStorage` (otevři odkaz místnosti ve 2. záložce prohlížeče).

## Spuštění lokálně
```powershell
python -m http.server 8199
```
Otevři `http://localhost:8199/`.

## Nasazení na Vercel (Online multiplayer)
1. Propoj repozitář na Vercelu.
2. Nastav environment proměnné ze sdíleného Upstash Redis (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`).
3. `/api/room` se automaticky aktivuje pro online místnosti přes internet.
