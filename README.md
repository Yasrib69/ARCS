# ARCS

Live captions that follow the person speaking, for deaf and hard-of-hearing students in a
classroom. This branch is the on-device version: it runs in the browser and can be
installed as an app on a phone or a computer.

| Folder | What it is |
| --- | --- |
| [`web/`](web/README.md) | The app. Face tracking runs on the device; captions use the browser's speech recognition. |
| [`stt_eval/`](stt_eval/README.md) | A test harness that compares speech-to-text providers on caption latency and word error rate. |

The server version (a Python backend with the original demo page) is on the
`server-version` branch.
