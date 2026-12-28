# Veil

Ultra-quick, highly secure 1-to-1 video calls. Two people open the site, swap a 5-character code, confirm a shared safety string, then talk peer-to-peer. No accounts, no database, no persistent logs.

![Veil lobby: share your 5-character code, preview your camera, and choose a privacy filter](docs/images/lobby.jpg)

## How to start a call

You need two browsers, phones, or tabs, plus camera and microphone permission.

1. Open Veil. Each person gets a private 5-character code that expires in five minutes. Tap **Copy** and send that code to your partner by any channel you already trust.
2. Type your partner’s code and tap **Pair**. Pairing waits until **both** people have entered each other’s codes.
3. When the codes match, both screens show the same safety symbols: three emoji plus a 6-digit hex code. Read them aloud. If they differ, tap **Decline**.
4. If the symbols match, both people tap **Confirm & Connect**. The call starts only after both confirms.
5. Talk peer-to-peer. Use **Clear**, **Face**, **Blur**, or **Pixel** if you want a local privacy filter. Tap **End** to hang up. Codes, keys, and handshake state are wiped immediately.

### 1. Share codes and pair

Each tab shows **Your code**. Enter the other person’s code under **Partner’s code**. A one-sided match waits; Veil pairs only after a mutual handshake.

![Waiting after entering a partner code, until the other person enters yours](docs/images/waiting.jpg)

### 2. Compare the safety symbols

The emoji and hex string are computed in the browser from the encryption handshake. A signaling server that swapped keys would show different symbols on each side.

![Mutual match screen with shared emoji and hex safety symbols](docs/images/confirm.jpg)

### 3. Talk, with optional privacy filters

After both confirms, audio and video travel directly between browsers. The badge shows the active protection, such as `E2EE + DTLS-SRTP`. Filters run on your device before video leaves the browser.

![Live Veil call with remote video, local preview, and in-call controls](docs/images/call.jpg)

![Face blur running locally in the lobby preview](docs/images/lobby-face-blur.jpg)

![Pixelate applied to the local camera during a call](docs/images/call-pixelate.jpg)

**Tips**

- Use **New code** if the countdown expires or you want a fresh handshake.
- **Flip** switches between front and rear cameras on phones.
- If camera permission is off, you can still join audio-only after pairing.
- Compare the safety symbols every time. That check is what detects a man-in-the-middle.

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:8787](http://localhost:8787) in two browser windows or phones. Each tab gets its own ephemeral code. Signaling uses `ws://` on the same host and port locally, and `wss://` automatically when the page is served over HTTPS.

```bash
npm test
npm run build
npm start
```

`npm start` serves the production build from the same Node process that upgrades `/ws`.

## TURN (optional)

STUN is enabled by default, including `stun.cloudflare.com`. Phones on different networks, cellular carriers, or iCloud Private Relay often need a TURN relay.

On Cloudflare, create a Realtime TURN key and store it as Worker secrets. The Worker then mints short-lived browser credentials. The TURN key itself never goes to the browser.

```bash
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_KEY_API_TOKEN
```

For the Node server, or for any other TURN provider, set static credentials:

```bash
TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349
TURN_USERNAME=veil
TURN_CREDENTIAL=secret
```

The browser fetches ICE servers from `/api/ice`. Media stays encrypted between the two browsers. A TURN relay only forwards that encrypted traffic when a direct path fails.

## Deploy

### Cloudflare

Veil can run on Cloudflare Workers at [https://veil.rodroses.com](https://veil.rodroses.com). The React app is served as static assets. Signaling lives in one Durable Object so 5-character codes stay unique and the mutual handshake still happens in a single coordinator.

```bash
npm install
npm run deploy
```

`wrangler.jsonc` attaches the custom domain `veil.rodroses.com`. Cloudflare creates the DNS record and certificate. Local Node hosting is unchanged: `npm run dev` and `npm start` still work.

Optional Worker variables match the Node environment table: `TURN_*`, `ALLOWED_ORIGINS`, and the rate-limit / WebSocket caps. For Cloudflare hosting, also set the `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` secrets so calls can relay across strict networks.

### Docker

```bash
docker build -t veil .
docker run --rm -p 8787:8787 \
  -e TURN_URLS -e TURN_USERNAME -e TURN_CREDENTIAL \
  veil
```

### Render

This repo includes `render.yaml`. Create a Web Service from the repo, or apply the Blueprint. Render terminates TLS and proxies WebSockets to the same process. Keep `TRUST_PROXY=1` so per-IP limits see the real client address.

### Fly / Railway

1. Create a Node or Docker service from this repo.
2. Build command: `npm install && npm run build`
3. Start command: `npm start`
4. Set `PORT` if the platform does not inject it.
5. Set `TRUST_PROXY=1` behind the platform proxy.
6. Add the `TURN_*` variables if you operate a TURN server.
7. Optionally set `ALLOWED_ORIGINS` to a comma-separated list of exact browser origins.

The process listens on `0.0.0.0:$PORT` (default `8787`) and upgrades `/ws` for signaling. Reverse proxies should allow WebSocket upgrades and idle timeouts longer than the 25s ping interval.

## How a call starts

1. Opening the site creates an in-memory session and a random 5-character code from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (no `0/O/1/I/L`).
2. The code expires after five minutes. The lobby shows a live countdown and a **New code** button.
3. Each person types the *other* person’s code. A partial match waits. Pairing happens only when A entered B **and** B entered A.
4. Both sides run an ephemeral ECDH P-256 exchange. The UI shows a Short Authentication String: three emoji plus a 6-digit hex code derived from the shared secret and both public keys.
5. Both people compare the SAS out loud, then tap **Confirm & Connect**. Decline, disconnect, or expiry destroys the pairing immediately.
6. Only after both confirms does WebRTC start. Audio and video travel directly between browsers (DTLS-SRTP). The signaling server relays SDP/ICE only.

## Security model

- **No persistence.** Session codes, handshake state, and public keys live in process memory and are wiped on disconnect, decline, hangup, expiry, or process shutdown.
- **WebSocket hardening.** `/ws` shares the HTTP server, validates `Origin` (same-origin by default, or `ALLOWED_ORIGINS`), caps payload size, limits concurrent sockets and message bursts per IP, and sends ping/pong heartbeats so proxies do not silently drop idle calls.
- **HTTP headers.** Production responses send CSP, HSTS, `nosniff`, `DENY` framing, `no-referrer`, and a Permissions-Policy that allows only camera and microphone on this origin.
- **Brute-force resistance.** Partner-code attempts are rate-limited per IP. Failed lookups count toward a stricter failure budget. Active sessions are globally capped.
- **Man-in-the-middle detection.** The SAS is computed in the browser from ECDH. A signaling server that swapped keys would produce different emoji/hex on each side. Users must compare the SAS before confirming.
- **Transport encryption.** WebRTC always uses DTLS-SRTP for the peer connection.
- **Optional frame E2EE.** When the browser supports WebRTC Encoded Transforms, each encoded audio/video frame is AES-GCM encrypted with directional HKDF keys and monotonically increasing IVs. Tampered or replayed frames are dropped. Chromium uses `createEncodedStreams`; other browsers use `RTCRtpScriptTransform`. The call badge reads `E2EE + DTLS-SRTP`. If transforms are unavailable, the call continues on `DTLS-SRTP P2P` and the badge says so.
- **Local privacy filters.** Clear, face blur, full blur, and pixelate run on a `<canvas>` in the browser. When a filter is active, only the processed canvas track is attached to `RTCPeerConnection`. Face blur uses a local MediaPipe BlazeFace model; if the detector cannot start, a center-oval blur is applied so privacy is never silently dropped.
- **Honest limits.** The operator of the signaling server can still see that two IPs paired and can attempt a MITM — that is why the SAS exists. TURN relays ciphertext when configured. This prototype does not provide accounts, contact lists, or multi-party rooms.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | HTTP + WebSocket port |
| `CODE_TTL_MS` | `300000` | Code lifetime |
| `RATE_LIMIT_MAX` | `12` | Code attempts per IP per window |
| `RATE_LIMIT_FAILURES` | `8` | Failed lookups per IP per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window |
| `MAX_SESSIONS` | `2000` | Global in-memory session cap |
| `ALLOWED_ORIGINS` | unset | Exact browser origins allowed to open `/ws` |
| `WS_MAX_PAYLOAD` | `32768` | Maximum WebSocket message size in bytes |
| `WS_MAX_CONNECTIONS_PER_IP` | `8` | Concurrent signaling sockets per IP |
| `WS_MAX_MESSAGES` | `40` | Signaling messages per socket per window |
| `WS_MESSAGE_WINDOW_MS` | `1000` | Message-rate window |
| `WS_HEARTBEAT_MS` | `25000` | Ping interval |
| `TRUST_PROXY` | production: on | Honor `X-Forwarded-For` |
| `TURN_URLS` | unset | Comma-separated TURN URLs |
| `TURN_USERNAME` | unset | TURN username |
| `TURN_CREDENTIAL` | unset | TURN credential |
| `TURN_KEY_ID` | unset | Cloudflare Realtime TURN key id |
| `TURN_KEY_API_TOKEN` | unset | Cloudflare Realtime TURN key secret |

## Tests

`npm test` covers code generation and expiry, partial vs full mutual handshake, decline and disconnect cleanup, rate limiting, ECDH/SAS/AES-GCM derivation, directional frame keys, WebSocket origin/payload/heartbeat/connection limits, security headers, session caps, and privacy-filter track selection.

## License

Veil is released under the [MIT License](LICENSE).

Third-party components keep their own licenses. Face blur uses Google MediaPipe Tasks Vision and the BlazeFace short-range model, which are Apache License 2.0.
