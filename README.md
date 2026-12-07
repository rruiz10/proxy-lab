# Proxy Lab

A self-hosted web proxy with a tabbed browser UI, built on
[Scramjet](https://github.com/MercuryWorkshop/scramjet) (URL/HTML/JS rewriting in a service worker)
and [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) (TCP-over-WebSocket relay).

## Run

```bash
npm install
npm start          # http://localhost:8080  (PORT / HOST env vars override)
```

Service workers only run on `https://` or `localhost`, so if you deploy it, put it behind HTTPS.
It needs a Node host (a VPS, Fly.io, Render, Railway, etc.); a static bucket can't run the Wisp relay.

## Deploy to Render (free)

1. Push this folder to a GitHub repo.
2. On [render.com](https://render.com), sign in with GitHub → **New → Blueprint** → pick the repo.
3. Enter an `ACCESS_PASSWORD` when asked, then **Deploy**.

`render.yaml` sets up everything else. Free instances sleep after ~15 minutes idle; the first
visit afterwards takes 30–60 s to wake up.

## Password

Set the `ACCESS_PASSWORD` environment variable to require a sign-in (recommended for anything
public). Without it, the proxy is open, which is fine on `localhost`.

## How it works

```
iframe ──request──▶ service worker (sw.js) ──RPC──▶ Controller (page)
                                                     │  Scramjet rewrites HTML/CSS/JS/URLs
                                                     ▼
                                       Epoxy transport (TLS in the browser, WASM)
                                                     │  WebSocket
                                                     ▼
                                       Wisp relay (server.js) ──TCP──▶ website
```

- `public/app.js`: UI (tabs, omnibox, history buttons, start page) and proxy bootstrap.
  Each tab is an iframe driven by a Scramjet `Frame`; proxied URLs look like
  `/~/sj/<controller>/<frame>/<encodeURIComponent(real url)>`.
- `public/sw.js`: hands proxied requests from the service worker to the controller.
- `server.js`: static files plus the Wisp relay on `/wisp/`. TLS is end-to-end
  (browser ↔ site), so the relay only sees encrypted bytes.

## Relay safety settings (server.js)

Private and loopback IPs are blocked (so the relay can't be used to reach your own network),
UDP is off, and streams are capped per host and in total. Tune `wisp.options` if you need to.

## Shortcuts

Alt+T new tab · Alt+W close tab · Alt+L focus address bar · middle-click a tab to close it.
