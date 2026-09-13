# SKYCAST — Sprint 1: Flat World Weather Map

Static Thai-first weather app with an interactive MapLibre 6.8.0 Mercator world map, OpenFreeMap Liberty geography, and 78 worldwide temperature anchors. Existing current/hourly/7-day/8–16-day forecasts remain intact.

Run from this folder: `py -m http.server 8800 --bind 127.0.0.1`, then open http://127.0.0.1:8800. No npm, build step, backend, API key, or environment variables.

Drag the map to pan, pinch/scroll or use +/− to zoom. Tap a temperature or geographic point to inspect current weather; choose “ดูพยากรณ์เต็ม” to update the detailed forecast. Search and GPS also focus the map. World View resets only the camera. Search is the keyboard/text alternative to visual map selection.

Global temperatures use three Open-Meteo batches (30/30/18 coordinates), requesting only current temperature and weather code. Global data and full forecasts have separate 10-minute localStorage caches; explicit refresh bypasses the corresponding cache. No polling. Map previews request a one-day lightweight payload, abort superseded requests, and keep at most 20 short-lived entries in memory. Missing values display —. Failed global updates retain labeled stale markers; preview failures offer retry; map failure does not block forecasts.

Privacy: no analytics, accounts, tracking, cookies, or cloud storage. Search text and weather coordinates go to Open-Meteo. MapLibre assets load from unpkg; map styles, fonts, and tiles load from OpenFreeMap, which receives tile requests for the viewed area. GPS requires browser permission. Last full-forecast location and weather caches stay on the device; clear site data to remove them. Camera dragging is not stored.

Sprint 1 is awaiting physical/user QA. The existing SKYCAST-CLOUDFLARE-PAGES.zip is the older v1.1 package and has NOT been regenerated for this sprint. After QA, a new runtime-only package can be prepared for Cloudflare Pages. index.html is at root. Runtime files: index.html, style.css, app.js, map.js. No deployment is performed automatically. HTTPS and WebGL2 are required for full map/GPS functionality; internet access is needed for external map resources.

Map credits: OpenFreeMap and OpenStreetMap contributors; weather by Open-Meteo. MapLibre is pinned to 6.8.0 through its browser ES module and matching CSS.

Omitted: atmosphere effects, news, AI, radar and additional layers, backend, dark mode, favorites, language switching. Physical iPhone Safari gestures and hardware performance require real-device verification.

Sprint 1 retains all 78 anchors and the existing caches/forecast renderer. A restrained five-color temperature label scale, a Temperature layer indicator, compact location summary, and world-centered camera replace the sphere. World View is camera-only. Day/night is intentionally omitted. No Sprint 2 features were added.


## Sprint 2 — Live Earth + Saved Cities + Day/Night

Today on Earth compares only the 78 monitored anchors: highest/lowest temperature, highest current precipitation (not rain probability), and highest wind speed. Global batches now include precipitation, wind speed/direction and cloud cover, using a versioned v2 cache; old temperatures remain a fallback. Highlights focus the existing map selection.

Save/remove up to eight locations in device localStorage (`skycast:saved:v1`). Saved records contain location metadata only. Ribbon temperatures reuse fresh global/forecast/preview caches; no additional ribbon requests. Storage errors are shown without breaking the map. Saved-city selection reuses the existing forecast loader.

The day/night overlay uses NOAA general solar-position equations, UTC time, seasonal declination and equation of time. A sampled geometric horizon polygon repeats with the map; navy fill is 28% opacity below text/temperature labels. This is an approximate geometric sunlight boundary, not a twilight/refraction forecast. Updates run once per minute while visible and on returning to the tab; the default-on toggle can hide it. Selected locations use a larger halo, a single brief pulse (disabled with reduced motion), and 35% opacity for other temperature markers.

Wind/cloud visualizations and all later-sprint features are intentionally omitted. No ZIP was generated or deployment performed; the existing ZIP remains the older v1.1 package. Runtime source now also includes solar.js. Physical-device QA is pending.

## Ask SKY — optional AI assistant

The new floating Ask SKY panel uses only the active detailed forecast: current weather, next 24 hourly entries and up to seven days. It never sends global anchors, Saved Cities or unrelated storage. Chat stays in browser memory, with at most four exchanges sent per request. Changing the active location cancels in-flight answers and clears cross-location history; map previews become AI context only after View Full Forecast. Model output is displayed as plain text.

Set the single ASK_SKY_ENDPOINT constant in ask-sky.js after manual Worker setup. It is intentionally empty now; the panel reports “AI ยังไม่ได้เชื่อมต่อใน Local Preview” and cannot generate answers. The independent Worker source/configuration and manual setup guide are in ../skycast-worker/. No credentials belong in frontend files. The normal static forecast remains available without AI.

Ask SKY adds a backend only for POST /ask; the Pages frontend, weather APIs and map remain unchanged. AI requests send the selected weather coordinates, compact forecast, question and recent chat to Cloudflare Workers AI. Nothing is persisted by the Worker. Tests use a mocked AI binding, including the other-city refusal case; actual model grounding/latency/quota and physical iPhone keyboard behavior still require QA. Streaming is omitted. No deployment or ZIP update was performed.
