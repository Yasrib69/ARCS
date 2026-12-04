# ARCS web app (on-device version)

Live captions that follow the person speaking. This version runs in the browser, on the
device itself, and can be installed as an app on a phone or a computer. It needs no backend.

| Part | Where it runs |
| --- | --- |
| Face tracking | On the device (MediaPipe in the browser). Video is never sent anywhere. |
| Finding the speaker | On the device, by matching lip movement to the sound. |
| Captions | The browser's speech recognition. In Chrome this sends audio to Google and needs internet. |

The server version (a Python backend plus the original demo page) is on the
`server-version` branch as the alternative.

## Run it

Needs Node 20 or newer.

```
cd web
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge. The first run downloads the face model (about 4 MB).

- `npm test` runs the tests for finding the speaker, the face tracker and the caption delay.
- `npm run build` writes the finished app to `web/dist`. It is plain files and can be hosted anywhere.
- `npm run preview` serves that build at http://localhost:4173, including the offline copy.

## Using it on a phone

Browsers only allow the camera and microphone on an `https` address (or `localhost`).

**On the same Wi-Fi, for testing:**

```
npm run lan
```

This serves the app over https with a self-made certificate and prints a `Network` address
such as `https://192.168.1.20:5173/`. Open that address on the phone. The browser warns that
the certificate is not trusted; choose Advanced, then Proceed. If the page does not load,
allow Node.js through the computer's firewall on private networks.

**For everyone else:** host the `dist` folder on any static host with https (GitHub Pages,
Netlify, Cloudflare Pages), then open that address on the phone.

To install: Chrome and Edge show an install button in the address bar. On iPhone and iPad,
tap Share, then Add to Home Screen.

## One speaker

ARCS captions one speaker, such as a professor in a classroom. When several faces are in
view, the caption goes to the person whose lip movement matches the sound, and stays with
them through pauses. **Caption position** in Settings puts the caption under the speaker's
face or along the bottom of the picture.

## Caption delay

Turn on **Show caption delay** in Settings to see, under the video, the time from the start
of each sentence to its first words appearing on screen, with the average so far. The
target in the requirements document is under 1000 ms. The comparison of speech-to-text
providers behind this figure is in `../stt_eval`.

## Known limits

- Captions need Chrome or Edge. Other browsers run face tracking only.
- On iPhone, speech recognition is unreliable and may not work in the installed app.
- The no-camera demo room and the accuracy test are only in the server version so far.
## Enhanced Accessibility Features

ARCS incorporates additional accessibility features
to support personalized learning, classroom communication,
and independent lecture review.

### Personalized Caption Appearance

Users can customize caption presentation according to
their individual visual accessibility and reading preferences.

- Three caption appearance modes:
  - Standard
  - High Contrast (yellow text on black)
  - Light (dark text on a light background)
- Five selectable font families:
  - System Default
  - Arial
  - Verdana
  - Georgia
  - Monospace
- Interactive caption appearance preview.
- Persistent font and color preferences using localStorage.
- Responsive and scrollable accessibility settings.
- Compatibility with existing caption sizing and
  automatic speaker-following functionality.

### Quick Communication Board

An accessible communication interface that supports
classroom participation and interaction.

- Preset classroom communication messages.
- Custom message composition.
- Requests for repetition and slower speech.
- Full-screen message display.
- Message copying and clearing.

### Lecture Review Dashboard

A dedicated interface for reviewing lecture content
and organizing important information.

- Transcript importing and reviewing.
- Keyword searching and highlighting.
- Lecture bookmarking.
- Important-content filtering.
- Personal study notes.
- Export functionality.
- Local data persistence.

## Accessing the Application

Once the development server is running, the following
components are available:

| Component | Local URL |
| --- | --- |
| Live Captioning | http://localhost:5173/ |
| Quick Communication Board | http://localhost:5173/communication-board.html |
| Lecture Review Dashboard | http://localhost:5173/lecture-review.html |

## Accessibility Design Goals

These enhancements aim to promote user autonomy,
personalized caption presentation, inclusive classroom
participation, and independent learning for Deaf and
hard-of-hearing students.
