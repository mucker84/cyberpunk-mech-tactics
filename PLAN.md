# Cyberpunk Mech Tactics (NEON HEX) — Plán projektu

## Koncept
Tahová izometrická kyberpunková strategie s mechy ve virtuální síti (styl *Into the Breach* / *XCOM*).
Vizuální předloha: [assets/concept.jpg](assets/concept.jpg).

## Architektura (Data-Driven)
- `data/units.json` — definice tříd mechů (HP, štít, pohyb, AP, seznam schopností, barvy/silueta).
- `data/abilities.json` — zbraně a speciální schopnosti (dosah, cena AP, poškození, cooldown, typ efektu).
- `data/maps.json` — hexové arény s výškami, kryty, hackovatelnými síťovými uzly a spawn body.
- `src/hex.js` — hexová matematika (axial/offset souřadnice, vzdálenosti, BFS dosah, izometrická projekce).
- `src/abilities.js` — registr efektů schopností (přímá palba, dělostřelecký oblouk, energetický štít, EMP, hackování uzlu).
- `src/engine.js` — čistý deterministický stavový stroj hry (akce, revize, deduplikace `actionId`, kontrola vítězství).
- `src/ai.js` — taktická AI (hodnocení výškové převahy, krytí, hackování uzlů, focus fire).
- `src/net.js` — síťová vrstva (Solo vs. AI, Lokální 1v1, Online 1v1 přes `/api/room` nebo lokální `BroadcastChannel` sandbox mezi taby).
- `api/room.mjs` — Vercel serverless API nad sdíleným Upstash Redis (`cmt:` prefix, TTL, atomická Lua CAS kontrola revize a `actionId`).
- `src/renderer.js` — izometrický 2.5D HTML5 Canvas renderer (hexové sloupy, výšky, kryty, datové uzly, mechy, lasery, oblouky, částice).
- `src/sfx.js` — syntetické kyberpunkové Web Audio zvuky.
- `src/main.js` — propojení enginu, HUDu, lobby, ovládání (desktop + dotyk) a multiplayeru.

## Pravidla v1 (MVP)
- Každá strana má 4 mechy: **AEGIS-7** (těžký štít), **ARACHNID-X** (dělostřelectvo), **SPECTRE-9** (odstřelovač/průzkum), **VECTOR-D** (hackovací dron).
- Každá jednotka má **2 AP** za tah (pohyb stojí 1 AP, zbraně/schopnosti 1–2 AP).
- **Výšková převaha:** střelba z vyššího patra přidává `+25 %` poškození.
- **Krytí:** jednotka stojící vedle holografické bariéry (nebo s aktivním štítem) má redukci poškození.
- **Vítězství:** zničit všechny nepřátelské mechy **NEBO** nasbírat **6 datových bodů** držením hacknutých síťových uzlů (každý ovládaný uzel dává +1 bod na začátku tahu).

## Denik
- 2026-12-29 · Antigravity · Založení plánu, datové architektury (JSON), hratelného 2D izometrického prototypu a multiplayeru (AI + Hot-seat + Online Redis/BroadcastChannel), ověřeno v Node i v prohlížeči · hotovo
