# emmedue7 · text-to-video generator

Turns plain text into a finished video: a living **physarum** (slime-mould) simulation as the
background, with the text fading in over it line by line, in the emmedue7 colours
(`#c4b25e` gold, `#ede8ce` cream) and Roboto. An optional audio file (mp3, …) is mixed in and
the text is timed to it.

You enter a title, the main text and tweak the visualizer in a web UI. The server renders the
simulation frame by frame (no screen or GPU needed), burns in the text and gives you an `.mp4`.
Instead of the simulation you can also use a looping **AI video generated with the Gemini API** as the background
(see [AI video background](#ai-video-background-gemini)).

```
 browser (React)  ──►  Node/Express API  ──►  physarum-render (C++, OpenGL compute via EGL)
                          │                          │ raw frames
                          └── timeline + ASS text ──►  ffmpeg  ──►  output.mp4
                          │                          ▲
                          └── Gemini API (optional) ──┘  AI clip, looped seamlessly
```

> **Licence note:** the simulation comes from *interactive-physarum* (CC BY-NC-SA 3.0) which is
> **non-commercial** and requires attribution. See [NOTICE.md](NOTICE.md).

---

## Quick start (Docker)

Requirements: Docker with the Compose plugin. Works on Linux, macOS and Windows (WSL2/Docker Desktop).

```bash
docker compose up --build
```

Open **http://localhost:8080**. The first build takes a few minutes. Stop with `Ctrl+C`
(or `docker compose down`). Videos are stored in the `emmedue7-data` Docker volume and survive restarts.

## Using it

1. Enter a **title** and the **main text** (or *Load .txt file*: when the first line is followed by a
   blank line it becomes the title, like in `EXAMPLE.txt`).
2. Optionally upload an **audio** file. The text timeline is stretched/compressed so it spans the audio;
   audio fades in and out. The video is as long as the audio (or longer if the text cannot be compressed enough).
3. Choose the **text appearance** (font and colour of the title and of the text) and the **background**
   (physarum simulation or AI video), then press **Quick preview (6 s)**. For the simulation the preview uses a small
   simulation so it is only an approximation of the final look, but it is a good way to pick colours and behaviour points.
4. Press **Generate video**. Progress and estimated time are shown under *Renders*; download when it is ready.
   Several videos can be queued; they render one after another.

### How the text is shown

* Blank lines in the text separate **screens**. Screens with more than *Max lines per screen* lines are split
  automatically (preferably after punctuation).
* The lines of a screen fade in **one after another**; the whole screen fades out together.
* How long a screen stays is `words / reading speed` (at least *Minimum per screen*).
* Layout: centred, font size chosen automatically so everything fits (16:9, vertical 9:16 or square).
  Long lines wrap automatically.

### Fonts and colours

Under *Text appearance* the **title** and the **main text** each get their own font and colour (colour picker, hex
value or one of the swatches). A live preview uses the very same font files as the video. The fonts are free families
installed in the Docker image: Roboto (default), Open Sans, Lato, Inter, Quicksand, Comfortaa, Cantarell, EB Garamond,
Liberation Serif, DejaVu Sans and DejaVu Serif. The title is always shown in bold capitals. Wider fonts automatically
wrap earlier so lines never leave the screen.

To offer another font, install it in the image (`Dockerfile`) and add it to the list in
[backend/src/fonts.js](backend/src/fonts.js) (name as reported by `fc-list`, plus its relative width).

### Visualizer settings

| Setting | What it does |
| --- | --- |
| Colors | `emmedue7` (gold & cream) plus the nine colour modes of the original program |
| Pen / Background behaviour | Two parameter sets ("Points" A–V from *36 Points*). The background uses one, the area around the invisible *pen* the other. Try combinations in the preview. |
| Pen size / movement | Size of the pen area and how fast it wanders (it follows a smooth autopilot path instead of a mouse) |
| Ripple every | A wave that pushes particles outward from the pen, every N seconds |
| Change behaviour every | Morphs to other Points every N seconds and re-seeds particles (0 = never) |
| Motion style | 1 = slow motion (default, calm, faster to render), 2 = original speed |
| Darken for legibility | Dims the background (plus a light vignette) so the text stays readable |
| Blur | Gaussian blur of the background (simulation or AI video), 0 = off. The unit is pixels at 720p, so the preview and the final video look alike. The text is not blurred |
| Seed | Same seed + same settings = same video |
| Quality / Particle density | Size of the simulation grid and particles per pixel. See *Performance* |

### Performance

Docker has no GPU by default, so the simulation runs on the **CPU** (Mesa *llvmpipe*). Rendering a frame takes
real work: 5.8 million particles in the original. Approximate times on an 8-core CPU:

| Quality | Simulation grid (16:9) | Time per simulation step |
| --- | --- | --- |
| Draft | 640×384 | ≈ 0.25 s |
| Standard | 960×544 | ≈ 0.5 s |
| High | 1280×736 | ≈ 1 s (at density 6, ≈ 5 M particles) |

A video needs `30 × motion-style` steps per second of video (30 for *Calm*, 60 for *Original speed*) plus ~400 warm-up
steps, so a 1-minute *Calm* video at *Draft* takes roughly 10 minutes. The UI shows an estimate that **calibrates itself**
after your first long render. Long texts (like the 580-line example ≈ 29 min of video) take hours;
use *Draft*, or split the text into several videos.

#### Optional: GPU rendering (Intel / AMD)

```bash
stat -c '%g' /dev/dri/renderD128         # group id of the render node, e.g. 109 or 992
RENDER_GID=109 docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
```

This passes `/dev/dri` into the container and disables software rendering. NVIDIA GPUs need the NVIDIA
Container Toolkit and an EGL-capable driver, which is not covered here. If GPU start-up fails, the job shows
the error; remove the override file to go back to the CPU.

## AI video background (Gemini)

Instead of the physarum simulation, the background can be a video generated by Google's **Gemini** video model
(`gemini-omni-1.2-flash` through the Gemini API *Interactions* endpoint). Gemini creates one short clip (3–15 s), which
is cropped to your format, **looped seamlessly** (the end cross-fades into the start) and then gets the same blur,
darkening, text and audio as the simulation. The clip's own sound is dropped.

### Set up

1. Create an API key at <https://aistudio.google.com/apikey>. Video generation is a paid feature, so the key's
   project needs billing enabled / access to the model; see the
   [Gemini API video docs](https://ai.google.dev/gemini-api/docs/video) for current prices and limits.
2. Copy the example file and put your key in it:

   ```bash
   cp .env.example .env
   # edit .env:  GEMINI_API_KEY=your-key-here
   ```

3. Start (or restart) the app: `docker compose up --build -d`. Docker Compose reads `.env` automatically.
   Without Docker, export the variable before starting the backend: `GEMINI_API_KEY=… npm run dev`.
4. In the web UI choose **Background → AI video (Gemini)**. If the option is greyed out, the key was not picked up.

The key only lives on the server: it is never sent to the browser, never written into a URL or log, and `.env` is
excluded from git and from the Docker image (`.gitignore`, `.dockerignore`).

### Using it

* **Prompt** – the text field describes the clip. It is saved in a JSON file (`ai-video.json`, see below), so
  *Save as default* makes it the starting prompt for every video; *Undo changes* goes back to the saved one and
  *Built-in prompt* restores the one shipped with the app. Tips: ask for *one continuous shot, no scene cuts, no
  text*, a calm, dark, low-contrast look so that the text stays readable, and describe the colours you want.
* **Format / aspect ratio** – Gemini renders 16:9 or 9:16. The video format decides which one is requested (16:9 for
  landscape and square, 9:16 for vertical); the square format is cropped from the 16:9 clip, just like the simulation.
* **Clip length / resolution** – 3–15 s and 360p / 720p / 1080p. Longer clips repeat less often; higher resolutions
  take longer to generate.
* **New variation** – the same prompt and settings reuse the clip generated before (cached in the `ai-cache` folder of
  the data volume), so the *Quick preview* and the final video cost a single request. Use *New variation* (or change the
  prompt, clip length or resolution) to generate a different clip.
* The side panel tells you whether a new Gemini request will be made. Generating takes about a minute or two; the job
  shows *generating AI clip…* meanwhile and can be cancelled. Rendering afterwards takes roughly 1–2 s per second
  of video at 720p on an 8-core CPU, regardless of the text length.

### The prompt file

```json
{
  "model": "gemini-omni-1.2-flash",
  "prompt": "Slow, hypnotic abstract background footage: …"
}
```

The app ships a default in [backend/config/ai-video.json](backend/config/ai-video.json). Prompts saved from the UI are
written to `ai-video.json` in the data directory (`/data/ai-video.json` in Docker, so they survive restarts) and take
precedence over the default. You can edit that file by hand as well, for example to change the `model`:

```bash
docker compose cp app:/data/ai-video.json ./ai-video.json   # edit it ...
docker compose cp ./ai-video.json app:/data/ai-video.json   # ... and copy it back
```

Every job keeps a copy of the prompt it was created with, so later edits do not change queued or finished jobs.

### Good to know

* Each new clip is a billable request to the Gemini API, and Google applies its content filters to the prompt and
  the result. A blocked or failed request shows up as the job's error message.
* Generated videos carry an invisible SynthID watermark added by Google.
* The Gemini API changes quickly. If Google retires the model, change `model` in the prompt file; the request code is in
  [backend/src/gemini.js](backend/src/gemini.js).

## Configuration

Environment variables of the `app` service (see `docker-compose.yml`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port inside the container (change the published port in the compose file) |
| `RENDER_CONCURRENCY` | `1` | Videos rendered at once (rendering already uses all cores) |
| `DATA_DIR` | `/data` | Where uploads, videos, cached AI clips and the saved AI prompt are stored |
| `GEMINI_API_KEY` | *(empty)* | Enables the AI video background. Set it in `.env` (see [AI video background](#ai-video-background-gemini)) |

Get videos out of the volume without the UI: `docker compose cp app:/data/jobs ./exported`.

> There is **no authentication**. Run it on your own machine or a trusted network; do not expose it to the internet.

## Development

```
renderer/    C++ headless simulation  (CMake, libepoxy + EGL)   → renderer/README.md
backend/     Node 18+/Express API, timeline, ASS subtitles, Gemini client, ffmpeg orchestration (+ tests)
frontend/    React + TypeScript + Vite UI
Dockerfile   multi-stage: build renderer → build frontend → slim runtime (ffmpeg, Mesa, fonts)
```

Without Docker (Debian/Ubuntu):

```bash
sudo apt install g++ cmake pkg-config libepoxy-dev libegl-dev libgl-dev \
                 ffmpeg fontconfig fonts-roboto fonts-open-sans fonts-lato fonts-inter fonts-quicksand \
                 fonts-comfortaa fonts-cantarell fonts-ebgaramond fonts-dejavu-core fonts-liberation \
                 libegl-mesa0 libgl1-mesa-dri nodejs npm
cmake -S renderer -B renderer/build && cmake --build renderer/build -j

cd backend && npm install
RENDERER_BIN=$PWD/../renderer/build/physarum-render \
RENDERER_SHADERS=$PWD/../renderer/shaders DATA_DIR=$PWD/../data \
LIBGL_ALWAYS_SOFTWARE=1 npm run dev          # API on :8080

cd frontend && npm install && npm run dev    # UI on :5173, proxies /api to :8080
```

Tests: `cd backend && npm test` (timeline, text splitting, ASS generation, fonts and colours, blur filter, settings
validation, Gemini client against a local mock server, prompt file). They need no API key and make no network calls.

To try the AI background without spending quota, point the backend at a stub of the API with
`GEMINI_API_BASE=http://127.0.0.1:9911/v1beta` (see `backend/test/gemini.test.js` for the three calls it needs).

### API (all JSON)

| Method & path | |
| --- | --- |
| `GET /api/options` | defaults, formats, colour modes, installed fonts, whether the AI background is available |
| `GET /api/fonts/:id/:weight` | font file (`regular`/`bold`) of one of the offered fonts, used for the live text preview |
| `GET`, `PUT`, `DELETE /api/ai/config` | read / save (`{prompt}`) / reset the AI prompt stored in `ai-video.json` |
| `POST /api/plan` | `{settings, audioDuration?}` → timeline, length, render-time estimate |
| `POST /api/jobs` | multipart: `settings` (JSON string), optional `audio` file, `preview=1` for a 6 s preview |
| `GET /api/jobs`, `GET /api/jobs/:id` | job list / status and progress |
| `GET /api/jobs/:id/video`, `/download` | the mp4 |
| `POST /api/jobs/:id/cancel`, `DELETE /api/jobs/:id` | |

### Using the renderer on its own

```bash
physarum-render --width=1280 --height=736 --frames=300 --seed=3 --out=frames.raw
ffmpeg -f rawvideo -pix_fmt rgb24 -s 1280x736 -framerate 30 -i frames.raw out.mp4
```

See [renderer/README.md](renderer/README.md) for all options.

## Troubleshooting

* **“could not create an OpenGL 4.5 core context”** – Mesa/EGL is missing or too old on the host (outside Docker),
  or the GPU override cannot access `/dev/dri`. Use the CPU image (`LIBGL_ALWAYS_SOFTWARE=1`).
* **Text in a fallback font** – the chosen font is not installed. The Docker image has all the fonts of the list;
  outside Docker install the packages listed under *Development*.
* **“AI video” is greyed out** – `GEMINI_API_KEY` is empty or was not passed to the container. Check `.env` (not
  `.env.example`) and recreate the container: `docker compose up -d`.
* **Job fails with “Gemini API error 403/404…”** – the key has no access to the model or the model name in
  `ai-video.json` is outdated. **429** means quota or rate limit reached; try again later.
* **“Gemini did not return a video”** – usually the prompt was blocked by Google's safety filters; reword it.
* **Render is very slow** – lower *Simulation quality*, *Particle density*, use *Calm* motion, or shorten the text.
* **Container restarted while rendering** – unfinished jobs are queued again automatically on start-up.
* **Upload rejected** – the file must be readable by ffmpeg as audio; maximum 300 MB.
