# physarum-render

Headless version of [interactive-physarum](https://github.com/Bleuje/interactive-physarum): no window,
no UI, no openFrameworks, no gamepad. It creates an OpenGL 4.5 core context through **EGL
(surfaceless)** – Mesa software rendering (llvmpipe) or a GPU render node – runs the original compute shaders
(`shaders/`) and writes raw `rgb24` frames to stdout / a file. The "pen" that the original moves with mouse or
gamepad is replaced by an autopilot (smooth wandering path, periodic waves, optional morphing between Points).

Build: `cmake -S . -B build && cmake --build build -j` (needs `libepoxy-dev libegl-dev libgl-dev`).
Run from anywhere with `--shaders=<dir>`; `LIBGL_ALWAYS_SOFTWARE=1` forces CPU rendering.

```
physarum-render [--key=value ...]    progress on stderr: "PROGRESS <step> <total>", "DONE <frames>"
```

| Option | Default | |
| --- | --- | --- |
| `--width`, `--height` | 1280, 736 | simulation grid, multiples of 32 |
| `--particles` | 5 767 168 | multiple of 128 (rounded) |
| `--frames` | 300 | frames written |
| `--steps-per-frame` | 2 | simulation steps per frame (the original runs 60 steps/s) |
| `--warmup` | 240 | steps before the first frame so that structures can form |
| `--seed` | 1 | random seed (particle start positions and autopilot) |
| `--pen-point`, `--bg-point` | 21, 21 | behaviour "Points" 0–21 (A–V) |
| `--color-mode` | 10 | 0–9 original colour modes, 10 = emmedue7 gold & cream |
| `--pen-size` | 0.3 | 0.05–1 |
| `--motion` | 1 | pen speed multiplier (in simulation seconds) |
| `--wave-every` | 6 | seconds (simulation time) between waves, 0 = off |
| `--morph-every` | 0 | seconds (simulation time) between Point changes, 0 = off |
| `--shaders` | `shaders` | directory with the `.glsl` files |
| `--out` | `-` | output file, `-` = stdout |

Pixel layout: top row first, `rgb24`, `width × height` per frame.
