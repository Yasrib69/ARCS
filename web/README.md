# ARCS web app (on-device version)

Live captions that follow the person speaking. This version runs in the browser, on the
device itself, and can be installed as an app on a phone or a computer. It needs no backend.

| Part | Where it runs |
| --- | --- |
| Face tracking | On the device (MediaPipe in the browser). Video is never sent anywhere. |
| Speaker lock | On the device. Same method as `backend/arcs/face/speaker.py`. |
| Captions | The browser's speech recognition. In Chrome this sends audio to Google and needs internet. |

The server version (Python backend plus the original demo page) is kept on the
`server-version` branch as the alternative.

## Run it

Needs Node 20 or newer.

```
cd web
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge. The first run downloads the face model (about 4 MB).

- `npm test` runs the tests for the speaker lock and face tracker.
- `npm run build` writes the finished app to `web/dist`. It is plain files and can be hosted anywhere.
- `npm run preview` serves that build at http://localhost:4173, including the offline copy.

## Using it on a phone

Browsers only allow the camera and microphone on an `https` address (or `localhost`), so a
phone cannot open your computer's IP address directly. Host the `dist` folder on any static
host with https (GitHub Pages, Netlify, Cloudflare Pages), then open that address on the phone.

To install: Chrome and Edge show an **Install app** button in the top bar. On iPhone and
iPad, tap Share, then Add to Home Screen.

## Known limits

- Captions need Chrome or Edge. Other browsers run face tracking only.
- On iPhone, speech recognition is unreliable and may not work in the installed app.
- The no-camera demo room and the accuracy test are only in the server version so far.
