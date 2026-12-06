# ScoreZone production catalog and shared restream

This project supplies LiveScore catalogs with addon fallback, daily stored channel mappings, DaddyLive-to-IPTV matching, server-verified 4K Premium locks and one FFmpeg ingest per watched channel. HEVC-labelled options are excluded.

## Pxxl

Use Node 22+, build `npm run build`, start `npm start`, and port 3000. FFmpeg is provided by the pinned ffmpeg-static package; the build verifies it. The included Dockerfile installs native FFmpeg as an alternative.

Keep the existing RELAY_SECRET and SESSION_API_KEY. Set CNC_MANIFEST_URL as a private server variable. Basketball, American Football, Hockey, and Baseball match playback use the IPTV Sports playlist and XMLTV guide at iptv.pxxl.pro. Other match playback and 24/7 TV use CNCverse. SCOREZONE_PUBLIC_ORIGIN defaults to https://testscore.pxxl.pro. Browser playback follows the Scorezone origin checks in site-access.mjs. Root and /healthz remain public for hosting health probes. /api/sessions is internal-only.

`GET /healthz` reports version `catalog-restream-v1`, FFmpeg readiness and whether the playlist variable is configured. The main frontend must only be deployed after this backend is healthy.

Internal ports 8791 and 8792 bind to loopback. Only PORT is exposed publicly. Public media is HTTPS through /restream; /hls remains compatible with existing signed relay links. No public endpoint accepts arbitrary provider URLs without the server API key.

Match lineups open ten minutes before the scheduled start and show up to two open feeds and one Premium feed. Set the private backend variable `FLIXNEST_EVENT_BASE` to the Flixnest event addon base or manifest URL to use Flixnest broadcaster names in place of DaddyLive. The backend matches those names to CNCverse streams and does not open Flixnest media during discovery. The IPTV Sports guide supplies its four assigned sports independently.

The admin **CNCverse proxy** panel generates signed one-hour playback links for direct CNCverse streams. Set the private backend variable `SCOREZONE_CNC_PROXY_DOWNLOAD_URL` to the full Webshare download URL to load the list at startup. Alternatively, use `SCOREZONE_CNC_PROXY_LIST` for newline-separated Webshare `IP:port:username:password` entries or `SCOREZONE_CNC_PROXY_FILE` for a private file. Normal CNC playback and admin links share the same pool. Proxy assignment starts on the first playback request, with up to three distinct active streams per IP and a 60-second idle timeout. Viewers of the same active stream share its slot. If every proxy is full, new streams receive HTTP 503. Upstream HTTP 429 is returned to the player.

Generated media and the daily catalog are under the operating system temporary directory by default. Set SCOREZONE_DATA_DIR to a persistent writable volume if Pxxl provides one. An unavailable configured directory falls back to temporary storage so startup can continue. Without a persistent volume, a restart rebuilds the daily scan. Idle video ingests stop after 60 seconds; inactive output files are cleaned. This initial configuration permits eight simultaneous active channels, each shared by all of its viewers.

The server copies codecs without transcoding. Source/provider account limits still apply. Premium tickets are capped at verified entitlement expiry. Secrets and provider source URLs stay on the backend.


### StremVerse playback

Set server-only `PLAYBACK_PROVIDER=stremverse` and `STREMVERSE_MANIFEST_URL` to your configured manifest URL. Keep the manifest private; do not use a VITE-prefixed variable. Deploy backend code supporting this provider before changing the variables.

The match catalog and DaddyLive broadcaster matching stay the same. The daily index imports StremVerse IPTV metadata, and selected dedicated channel entries resolve only when watched. Merged event bundles are excluded. Playback uses the Node cached HLS relay, preserving the provider's original H.264/AAC segments instead of running an FFmpeg ingest. Concurrent requests for the same media URL share downloads and cached bytes within this backend process.

Existing premium checks, entitlement expiry, HEVC/DStv filtering and site-origin restrictions still apply. Saved manual channels are rematched by channel identity, region and 4K tier where an equivalent entry exists; explicit locks and order remain effective. Unmatched legacy entries stay in saved settings for rollback but do not play through the previous provider. Frontend changes are not required for the existing `/hls/` playback URLs.


### Supplemental XMLTV guide and playlist

The backend imports `https://iptv.pxxl.pro/epg` and `/playlist` once per 24 hours, coalesces imports and persists the last successful snapshot in SCOREZONE_DATA_DIR. An upstream failure retains the previous snapshot and applies a retry cooldown. No channels are opened during import or match discovery.

Guide matching requires both teams in the title or description and a matching programme interval; highlights and replays are excluded. XMLTV channel IDs join directly to playlist entries, including numbered event slots. These channels supplement DaddyLive and the configured playback provider. Existing manual removal, ordering and Premium rules still apply.

Rebel's continuous MPEG-TS feeds are opened only on selection by the existing bounded shared FFmpeg restream manager, then served as HLS. Each active channel shares one backend ingest; idle feeds stop after 30 seconds. This path requires FFmpeg on the backend, independently of the current provider's original-segment relay. No frontend change or extra environment variable is required.


### Flixnest plus Clown event discovery

CNC playback discovery reads the configured Flixnest manifest and its current live-TV/event catalogs (including Trex), extracts broadcaster labels, and matches their country and channel number to CNC entries. FLIXNEST_EVENT_BASE can specify the metadata account; otherwise it is derived from IPTV_PLAYLIST_URL. Flixnest playback URLs are never opened for this lookup.

Each fixture also searches Clown's own event metadata, even if some Flixnest broadcasters already matched. Independent event feeds are matched by both teams (or the single event title), excluding replays and incompatible inline dates. Known STAN and EPL channel-label differences are normalized without dropping country or channel number. Results are merged by stable channel ID and use the existing lineup, Premium and admin rules. Four guide-backed sports can retain their guide channels alongside these results.

Successful Flixnest metadata results are cached for 24 hours, empty results for five minutes, and concurrent lookups are coalesced. Clown searches retain the existing persistent catalog cache and search budget. Discovery does not measure bitrates or probe video streams.
