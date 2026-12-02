# emmedue7 · text-to-video generator

Turns plain text into a finished video: a living **physarum** (slime-mould) simulation as the
background, with the text fading in over it line by line, in the emmedue7 colours
(`#c4b25e` gold, `#ede8ce` cream) and Roboto. An optional audio file (mp3, …) is mixed in and
the text is timed to it.

You enter a title, the main text and tweak the visualizer in a web UI. The server renders the
simulation frame by frame (no screen or GPU needed), burns in the text and gives you an `.mp4`.

```
 browser (React)  ──►  Node/Express API  ──►  physarum-render (C++, OpenGL compute via EGL)
                          │                          │ raw frames
                          └── timeline + ASS text ──►  ffmpeg  ──►  output.mp4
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
3. Tweak the **visualizer** and press **Quick preview (6 s)**. The preview uses a small simulation so it is
   only an approximation of the final look, but it is a good way to pick colours and behaviour points.
4. Press **Generate video**. Progress and estimated time are shown under *Renders*; download when it is ready.
   Several videos can be queued; they render one after another.

### How the text is shown

* Blank lines in the text separate **screens**. Screens with more than *Max lines per screen* lines are split
  automatically (preferably after punctuation).
* The lines of a screen fade in **one after another**; the whole screen fades out together.
* How long a screen stays is `words / reading speed` (at least *Minimum per screen*).
* Layout: centred, font size chosen automatically so everything fits (16:9, vertical 9:16 or square).
  Long lines wrap automatically.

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

## Configuration

Environment variables of the `app` service (see `docker-compose.yml`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port inside the container (change the published port in the compose file) |
| `RENDER_CONCURRENCY` | `1` | Videos rendered at once (rendering already uses all cores) |
| `DATA_DIR` | `/data` | Where uploads and videos are stored |

Get videos out of the volume without the UI: `docker compose cp app:/data/jobs ./exported`.

> There is **no authentication**. Run it on your own machine or a trusted network; do not expose it to the internet.

## Development

```
renderer/    C++ headless simulation  (CMake, libepoxy + EGL)   → renderer/README.md
backend/     Node 18+/Express API, timeline, ASS subtitles, ffmpeg orchestration (+ tests)
frontend/    React + TypeScript + Vite UI
Dockerfile   multi-stage: build renderer → build frontend → slim runtime (ffmpeg, Mesa, Roboto)
```

Without Docker (Debian/Ubuntu):

```bash
sudo apt install g++ cmake pkg-config libepoxy-dev libegl-dev libgl-dev \
                 ffmpeg fonts-roboto libegl-mesa0 libgl1-mesa-dri nodejs npm
cmake -S renderer -B renderer/build && cmake --build renderer/build -j

cd backend && npm install
RENDERER_BIN=$PWD/../renderer/build/physarum-render \
RENDERER_SHADERS=$PWD/../renderer/shaders DATA_DIR=$PWD/../data \
LIBGL_ALWAYS_SOFTWARE=1 npm run dev          # API on :8080

cd frontend && npm install && npm run dev    # UI on :5173, proxies /api to :8080
```

Tests: `cd backend && npm test` (timeline, text splitting, ASS generation, settings validation).

### API (all JSON)

| Method & path | |
| --- | --- |
| `GET /api/options` | defaults, formats, colour modes |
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
* **Text in a fallback font** – install Roboto (`fonts-roboto`); the Docker image already has it.
* **Render is very slow** – lower *Simulation quality*, *Particle density*, use *Calm* motion, or shorten the text.
* **Container restarted while rendering** – unfinished jobs are queued again automatically on start-up.
* **Upload rejected** – the file must be readable by ffmpeg as audio; maximum 300 MB.
