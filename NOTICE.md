Third-party material
=====================

interactive-physarum (Etienne Jacob)
------------------------------------
`renderer/shaders/*.glsl` and `renderer/src/points_basematrix.h` are copied from, and
`renderer/src/*` is derived from, https://github.com/Bleuje/interactive-physarum
(see the original in `interactive-physarum/`).

    License Creative Commons Attribution-NonCommercial-ShareAlike 3.0 Unported

Changes in this project: removed the interactive UI, gamepad/keyboard/mouse handling and
openFrameworks; the simulation loop was re-implemented as a headless OpenGL/EGL program
driven by an autopilot; a gold/cream colour mode (mode 10) was added to the deposit shader.

As the licence requires, derivatives are shared under the same terms (CC BY-NC-SA 3.0):
**non-commercial use only**, with attribution.

36 Points (Sage Jenson, "mxsage")
---------------------------------
The simulation parameters and technique originate from https://www.sagejenson.com/36points/.
interactive-physarum is "derived from mxsage's 36 points"; please keep this credit if you
publish videos made with this tool.

Suggested credit line for published videos / pages:

    Visuals: physarum simulation after Etienne Jacob (interactive-physarum) and Sage Jenson (36 Points)

Fonts and libraries
-------------------
* Roboto (Apache License 2.0), installed from the Debian `fonts-roboto` package / `@fontsource/roboto`.
* FFmpeg (LGPL/GPL), Mesa (MIT), libepoxy (MIT), React (MIT), Vite (MIT), Express (MIT), Multer (MIT).
