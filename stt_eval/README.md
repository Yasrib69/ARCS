# Speech-to-text provider comparison

A test harness that compares streaming speech-to-text providers for ARCS. It plays the same
recorded sentences to each provider, exactly as a microphone would deliver them, and measures
how accurate the captions are and how long they take to arrive.

| Provider | Where it runs | How it is measured |
| --- | --- | --- |
| Web Speech API | the browser vendor's cloud (Google in Chrome) | a test page in the browser |
| Deepgram | cloud | `python -m arcs_eval run` |
| AssemblyAI | cloud | `python -m arcs_eval run` |
| Whisper | on this machine | `python -m arcs_eval run`, streamed the way the ARCS server version does it |

## What is measured

- **Word error rate (WER):** the share of words the provider got wrong, against the reference
  transcript. Capitals, punctuation and how small numbers are written do not count as errors.
- **First-caption latency:** from the moment speech starts in the clip to the first words arriving.
- **Final latency:** from the moment speech ends to the caption being marked final.
- **End to end:** first-caption latency plus the time ARCS needs to draw a caption (35 ms, two
  screen frames, unless you pass another figure), compared with the 1000 ms target in the
  requirements document.

Every clip is measured several times (five by default). The report gives the average and the
standard deviation of each measurement, so network variation shows up as spread.

Each clip is streamed at the speed it was spoken, in 100 ms pieces, followed by two seconds of
silence. A caption's arrival time can therefore be compared directly with when its words were said.

## Setup

Needs Python 3.11 or 3.12.

```
cd stt_eval
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

For the cloud providers, copy `.env.example` to `.env` and put in an API key from each of
https://console.deepgram.com and https://www.assemblyai.com/dashboard. A provider without a key
is skipped. `.env` is ignored by git; never commit a key.

## 1. Build the test set

```
python -m arcs_eval build-testset --download
```

This downloads Mini LibriSpeech (about 126 MB, public-domain audiobooks read by volunteers,
CC BY 4.0, https://www.openslr.org/31/), picks one sentence from each of eight speakers (female
and male voices in turn), and writes each one in three conditions:

| Condition | What it is |
| --- | --- |
| clean | the sentence at a normal speaking level |
| quiet | the same sentence 20 dB lower, like a soft voice or a distant microphone |
| noise | the same sentence with classroom background noise 10 dB below the speech |

That gives 24 clips in `testset/clips`, each with its reference transcript next to it, and
`testset/manifest.json` listing them. The same `--seed` always picks the same clips.

The background noise is several other voices talking at once, built from recordings that are not
in the test set. To use a real classroom recording instead, pass `--noise-file room.wav`.

To use your own recordings instead of LibriSpeech, put `speaker_name.wav` files (16-bit WAV, 5 to
15 seconds) in a folder, each with its transcript in a `.txt` file of the same name, and run
`python -m arcs_eval build-testset --from-dir that-folder`. With fewer than four speakers you also
need `--noise-file`.

## 2. Measure Deepgram, AssemblyAI and Whisper

```
python -m arcs_eval run --runs 5
```

Each measurement takes as long as its clip, so the full set (24 clips, 3 providers, 5 runs) takes
about an hour and a half. It can be stopped and started again: measurements already taken are
kept. For a quick trial, add `--limit 3 --runs 1`. To measure some providers only, add for
example `--providers deepgram whisper`.

Whisper's first run downloads its model (about 75 MB for `tiny.en`). Set `WHISPER_MODEL` in
`.env` to measure another size.

## 3. Measure the Web Speech API

```
python -m arcs_eval webspeech --runs 5
```

This opens a page in the browser. Use Chrome or Edge, press **Start**, and leave the tab in front
until it says it has finished (about half an hour). Then press Ctrl+C in the terminal.

The page has two ways to play the clips. **Direct** feeds each clip straight into speech
recognition and is the fair comparison; it needs a recent Chrome or Edge. If nothing is
recognised, use **Through the speakers and microphone** in a quiet room, and say in the paper
that this provider was measured through the air.

## 4. Write the report

```
python -m arcs_eval report
```

This writes `results/summary.md` (the tables, per condition and overall) and `results/summary.csv`
(the same figures with median, minimum and maximum). Every single measurement, including each
caption update and when it arrived, is in `results/raw.jsonl`.

## Measuring ARCS itself

The harness measures the providers on their own. To see the delay in the running app, open the
web app, turn on **Show caption delay** in Settings, and start captioning. The bar under the video
then shows the time from the start of each sentence to its first words appearing on screen, and
the average so far, coloured red when it is over the 1000 ms target.

## Tests

```
python -m pytest
```

The tests cover the word error rate, the latency calculation, the test set builder and a full run
of the harness with a stand-in provider, so they need no keys and no network.

## Things to know when reading the results

- Latency to the cloud providers depends on the connection it was measured on. Say which network
  was used.
- Whisper's latency depends on the computer. Say which one was used.
- The noise condition is simulated unless a real classroom recording was supplied.
- LibriSpeech is read speech, which is easier to recognise than a lecture. Error rates in a real
  classroom will be higher for every provider; the comparison between providers is what matters.
- Direct playback into the Web Speech API has no 100 ms pieces, so its latency is not held back by
  that step as the others' is.
