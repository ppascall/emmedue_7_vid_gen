// Headless, UI-less renderer for the physarum simulation.
//
// The simulation (compute shaders, parameter matrix, update loop) is derived from
// "interactive-physarum" by Etienne Jacob (CC BY-NC-SA 3.0), itself derived from
// "36 Points" by Sage Jenson (mxsage). See ../NOTICE.md.
//
// There is no window, no openFrameworks and no gamepad: an EGL surfaceless context is used
// (Mesa software rendering or a GPU render node), and the "pen" is driven by an autopilot.
// Raw RGB24 frames are written to stdout (or --out), progress goes to stderr.

#include <epoxy/egl.h>
#include <epoxy/gl.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <map>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "points.h"

namespace
{
constexpr int PARTICLE_WORK_GROUP = 128;
constexpr int GRID_WORK_GROUP = 32;
constexpr float DECAY_FACTOR = 0.75f;
constexpr float DEPOSIT_FACTOR = 0.003f;
constexpr float PIXEL_SCALE_FACTOR = 250.0f;
constexpr float SIM_FPS = 60.0f; // the original simulation was tuned for 60 steps per second
constexpr int MAX_WAVES = 5;
constexpr int MAX_RANDOM_SPAWN = 5;
constexpr float TRANSITION_DURATION = 0.5f;
constexpr float SPAWN_FRACTION = 0.1f;

struct Config
{
    int width = 1280;  // simulation size, multiple of 32
    int height = 736;  // simulation size, multiple of 32
    int particles = 512 * 512 * 22;
    int frames = 300;
    int stepsPerFrame = 2;
    int warmupSteps = 240;
    unsigned seed = 1;
    int penPoint = 21;
    int bgPoint = 21;
    int colorMode = 10;
    float penSize = 0.3f;
    float motion = 1.0f;
    float waveEvery = 6.0f;
    float morphEvery = 0.0f;
    std::string shaderDir = "shaders";
    std::string out = "-";
};

[[noreturn]] void fail(const std::string &msg)
{
    std::cerr << "ERROR " << msg << std::endl;
    std::exit(1);
}

Config parseArgs(int argc, char **argv)
{
    Config c;
    std::map<std::string, std::string> kv;
    for (int i = 1; i < argc; i++)
    {
        std::string a = argv[i];
        if (a.rfind("--", 0) != 0)
            fail("unexpected argument " + a);
        auto eq = a.find('=');
        if (eq == std::string::npos)
            fail("expected --key=value, got " + a);
        kv[a.substr(2, eq - 2)] = a.substr(eq + 1);
    }
    auto num = [&](const char *k, auto &dst)
    {
        auto it = kv.find(k);
        if (it == kv.end())
            return;
        try
        {
            dst = static_cast<std::remove_reference_t<decltype(dst)>>(std::stod(it->second));
        }
        catch (...)
        {
            fail(std::string("invalid number for --") + k);
        }
        kv.erase(it);
    };
    num("width", c.width);
    num("height", c.height);
    num("particles", c.particles);
    num("frames", c.frames);
    num("steps-per-frame", c.stepsPerFrame);
    num("warmup", c.warmupSteps);
    num("seed", c.seed);
    num("pen-point", c.penPoint);
    num("bg-point", c.bgPoint);
    num("color-mode", c.colorMode);
    num("pen-size", c.penSize);
    num("motion", c.motion);
    num("wave-every", c.waveEvery);
    num("morph-every", c.morphEvery);
    if (kv.count("shaders"))
    {
        c.shaderDir = kv["shaders"];
        kv.erase("shaders");
    }
    if (kv.count("out"))
    {
        c.out = kv["out"];
        kv.erase("out");
    }
    if (!kv.empty())
        fail("unknown option --" + kv.begin()->first);

    if (c.width < GRID_WORK_GROUP || c.height < GRID_WORK_GROUP || c.width % GRID_WORK_GROUP || c.height % GRID_WORK_GROUP)
        fail("width and height must be multiples of 32");
    c.particles = std::max(PARTICLE_WORK_GROUP, c.particles / PARTICLE_WORK_GROUP * PARTICLE_WORK_GROUP);
    c.frames = std::max(1, c.frames);
    c.stepsPerFrame = std::clamp(c.stepsPerFrame, 1, 16);
    c.warmupSteps = std::max(0, c.warmupSteps);
    c.penPoint = std::clamp(c.penPoint, 0, 21);
    c.bgPoint = std::clamp(c.bgPoint, 0, 21);
    c.colorMode = std::clamp(c.colorMode, 0, 10);
    c.penSize = std::clamp(c.penSize, 0.05f, 1.0f);
    return c;
}

void initContext()
{
    // Mesa picks the surfaceless platform (no X/Wayland needed); a GPU render node is used if available
    setenv("EGL_PLATFORM", "surfaceless", 0);
    EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
    if (dpy == EGL_NO_DISPLAY)
        fail("no EGL display available");

    EGLint major, minor;
    if (!eglInitialize(dpy, &major, &minor))
        fail("eglInitialize failed");
    if (!eglBindAPI(EGL_OPENGL_API))
        fail("OpenGL API not available through EGL");

    const EGLint cfgAttribs[] = {EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_NONE};
    EGLConfig cfg;
    EGLint n = 0;
    if (!eglChooseConfig(dpy, cfgAttribs, &cfg, 1, &n) || n < 1)
        fail("no suitable EGL config");

    const EGLint ctxAttribs[] = {EGL_CONTEXT_MAJOR_VERSION, 4, EGL_CONTEXT_MINOR_VERSION, 5,
                                 EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT, EGL_NONE};
    EGLContext ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctxAttribs);
    if (ctx == EGL_NO_CONTEXT)
        fail("could not create an OpenGL 4.5 core context (compute shaders are required)");

    const EGLint pbAttribs[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
    EGLSurface surf = eglCreatePbufferSurface(dpy, cfg, pbAttribs);
    if (!eglMakeCurrent(dpy, surf, surf, ctx))
        fail("eglMakeCurrent failed");

    std::cerr << "INFO GL " << glGetString(GL_VERSION) << " | " << glGetString(GL_RENDERER) << std::endl;
}

std::string readFile(const std::string &path)
{
    std::ifstream f(path, std::ios::binary);
    if (!f)
        fail("cannot read " + path);
    std::stringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

GLuint buildComputeProgram(const std::string &path)
{
    std::string src = readFile(path);
    const char *csrc = src.c_str();
    GLuint sh = glCreateShader(GL_COMPUTE_SHADER);
    glShaderSource(sh, 1, &csrc, nullptr);
    glCompileShader(sh);
    GLint ok = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
    if (!ok)
    {
        char log[4096];
        glGetShaderInfoLog(sh, sizeof(log), nullptr, log);
        fail("shader " + path + ": " + log);
    }
    GLuint prog = glCreateProgram();
    glAttachShader(prog, sh);
    glLinkProgram(prog);
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok)
    {
        char log[4096];
        glGetProgramInfoLog(prog, sizeof(log), nullptr, log);
        fail("link " + path + ": " + log);
    }
    glDeleteShader(sh);
    return prog;
}

struct Program
{
    GLuint id = 0;
    GLint loc(const char *name) const { return glGetUniformLocation(id, name); }
    void i(const char *n, int v) const { glUniform1i(loc(n), v); }
    void f(const char *n, float v) const { glUniform1f(loc(n), v); }
    void fv(const char *n, const float *v, int count) const { glUniform1fv(loc(n), count, v); }
};

GLuint makeTexture(int w, int h, GLenum fmt)
{
    GLuint t;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexStorage2D(GL_TEXTURE_2D, 1, fmt, w, h);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    return t;
}

GLuint makeBuffer(size_t bytes, const void *data)
{
    GLuint b;
    glGenBuffers(1, &b);
    glBindBuffer(GL_SHADER_STORAGE_BUFFER, b);
    glBufferData(GL_SHADER_STORAGE_BUFFER, bytes, data, GL_DYNAMIC_DRAW);
    return b;
}

float smoothClamp01(float x) { return std::clamp(x, 0.0f, 1.0f); }

// Autopilot replacing the mouse / gamepad: a smooth wandering pen, periodic waves and spawns.
struct Autopilot
{
    std::mt19937 rng;
    float f[3][2], ph[3][2];
    explicit Autopilot(unsigned seed) : rng(seed * 7919u + 13u)
    {
        std::uniform_real_distribution<float> fr(0.035f, 0.11f), p(0.f, 6.2831853f);
        for (auto &row : f)
            for (float &v : row)
                v = fr(rng);
        for (auto &row : ph)
            for (float &v : row)
                v = p(rng);
    }
    void pen(float t, float speed, int w, int h, float &x, float &y) const
    {
        float s = t * speed * 6.2831853f;
        float nx = 0.5f + 0.30f * std::sin(s * f[0][0] + ph[0][0]) + 0.14f * std::sin(s * f[1][0] * 2.3f + ph[1][0]) + 0.05f * std::sin(s * f[2][0] * 5.1f + ph[2][0]);
        float ny = 0.5f + 0.30f * std::sin(s * f[0][1] + ph[0][1]) + 0.14f * std::sin(s * f[1][1] * 2.1f + ph[1][1]) + 0.05f * std::sin(s * f[2][1] * 4.7f + ph[2][1]);
        x = std::clamp(nx, 0.f, 1.f) * w;
        y = std::clamp(ny, 0.f, 1.f) * h;
    }
};
} // namespace

int main(int argc, char **argv)
{
    Config cfg = parseArgs(argc, argv);
    initContext();

    Program setter{buildComputeProgram(cfg.shaderDir + "/computeshader_setter.glsl")};
    Program mover{buildComputeProgram(cfg.shaderDir + "/computeshader_move.glsl")};
    Program deposit{buildComputeProgram(cfg.shaderDir + "/computeshader_deposit.glsl")};
    Program diffusion{buildComputeProgram(cfg.shaderDir + "/computeshader_diffusion.glsl")};

    const int W = cfg.width, H = cfg.height, N = cfg.particles;

    std::mt19937 rng(cfg.seed);
    std::uniform_real_distribution<float> u01(0.f, 1.f);
    auto u16 = [](float x) { return static_cast<uint16_t>(std::lround(std::clamp(x, 0.f, 1.f) * 65535.f)); };

    std::vector<uint16_t> particles(size_t(N) * 6);
    for (int i = 0; i < N; i++)
    {
        uint16_t *p = &particles[size_t(i) * 6];
        p[0] = u16(u01(rng));
        p[1] = u16(u01(rng));
        p[2] = u16(u01(rng));
        p[3] = u16(u01(rng));
        p[4] = 0;
        p[5] = 0;
    }

    std::vector<uint32_t> counter(size_t(W) * H, 0);
    GLuint particlesBuf = makeBuffer(particles.size() * sizeof(uint16_t), particles.data());
    GLuint counterBuf = makeBuffer(counter.size() * sizeof(uint32_t), counter.data());
    std::vector<PointSettings> simParams(NUMBER_OF_USED_POINTS);
    GLuint paramsBuf = makeBuffer(simParams.size() * sizeof(PointSettings), simParams.data());
    glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 2, particlesBuf);
    glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 3, counterBuf);
    glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 5, paramsBuf);

    GLuint trailA = makeTexture(W, H, GL_RG16F);
    GLuint trailB = makeTexture(W, H, GL_RG16F);
    GLuint display = makeTexture(W, H, GL_RGBA8);
    glBindImageTexture(4, display, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RGBA8);

    PointsDataManager points;
    points.selectedIndices[0] = cfg.penPoint;
    points.selectedIndices[1] = cfg.bgPoint;
    points.reloadUsedPointsTargets();
    for (int k = 0; k < NUMBER_OF_USED_POINTS; k++)
        points.currentPointValues[k] = points.usedPointsTargets[k];

    Autopilot pilot(cfg.seed);

    std::array<float, MAX_WAVES> waveX{}, waveY{}, waveT{}, waveSigma{};
    for (int i = 0; i < MAX_WAVES; i++)
    {
        waveX[i] = W / 2.f;
        waveY[i] = H / 2.f;
        waveT[i] = -12345.f;
        waveSigma[i] = 0.5f;
    }
    int waveIndex = 0;
    std::array<float, MAX_RANDOM_SPAWN> spawnX{}, spawnY{};
    int spawnCount = 0;
    float transitionTrigger = -12345.f;
    int morphCounter = 0;
    float nextWave = cfg.waveEvery > 0 ? cfg.waveEvery * 0.5f : 1e30f;
    float nextMorph = cfg.morphEvery > 0 ? cfg.morphEvery : 1e30f;

    std::vector<uint8_t> rgba(size_t(W) * H * 4), rgb(size_t(W) * H * 3);
    FILE *out = cfg.out == "-" ? stdout : std::fopen(cfg.out.c_str(), "wb");
    if (!out)
        fail("cannot open output " + cfg.out);

    const long totalSteps = long(cfg.warmupSteps) + long(cfg.frames) * cfg.stepsPerFrame;
    long step = 0;
    int framesDone = 0;

    auto barrier = [] { glMemoryBarrier(GL_ALL_BARRIER_BITS); };

    auto simulate = [&]()
    {
        const float t = step / SIM_FPS;

        if (t >= nextWave)
        {
            float px, py;
            pilot.pen(t, cfg.motion, W, H, px, py);
            waveX[waveIndex] = px;
            waveY[waveIndex] = py;
            waveT[waveIndex] = t;
            waveSigma[waveIndex] = cfg.penSize;
            waveIndex = (waveIndex + 1) % MAX_WAVES;
            nextWave += cfg.waveEvery;
        }
        int spawnType = 0;
        if (t >= nextMorph)
        {
            morphCounter++;
            int n = points.getNumberOfPoints();
            points.selectedIndices[0] = (cfg.penPoint + morphCounter * 3) % n;
            points.selectedIndices[1] = (cfg.bgPoint + morphCounter) % n;
            points.reloadUsedPointsTargets();
            transitionTrigger = t;
            nextMorph += cfg.morphEvery;
            spawnType = 2;
            spawnCount = MAX_RANDOM_SPAWN;
            for (int i = 0; i < spawnCount; i++)
            {
                float theta = u01(rng) * 6.2831853f, r = std::sqrt(u01(rng));
                spawnX[i] = r * std::cos(theta);
                spawnY[i] = r * std::sin(theta);
            }
        }

        float progress = smoothClamp01((t - transitionTrigger) / TRANSITION_DURATION);
        points.updateCurrentValuesFromTransitionProgress(progress);
        for (int k = 0; k < NUMBER_OF_USED_POINTS; k++)
            simParams[k] = points.getPointsParamsFromArray(points.currentPointValues[k]);
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, paramsBuf);
        glBufferSubData(GL_SHADER_STORAGE_BUFFER, 0, simParams.size() * sizeof(PointSettings), simParams.data());

        float penX, penY;
        pilot.pen(t, cfg.motion, W, H, penX, penY);

        // reset particle counters
        glUseProgram(setter.id);
        setter.i("width", W);
        setter.i("height", H);
        setter.i("value", 0);
        glDispatchCompute(W / GRID_WORK_GROUP, H / GRID_WORK_GROUP, 1);
        barrier();

        glBindImageTexture(0, trailA, 0, GL_FALSE, 0, GL_READ_ONLY, GL_RG16F);
        glBindImageTexture(1, trailB, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RG16F);

        glUseProgram(mover.id);
        mover.i("width", W);
        mover.i("height", H);
        mover.f("time", t);
        mover.f("actionAreaSizeSigma", cfg.penSize);
        mover.f("actionX", penX);
        mover.f("actionY", penY);
        mover.f("moveBiasActionX", 0.f);
        mover.f("moveBiasActionY", 0.f);
        mover.fv("waveXarray", waveX.data(), MAX_WAVES);
        mover.fv("waveYarray", waveY.data(), MAX_WAVES);
        mover.fv("waveTriggerTimes", waveT.data(), MAX_WAVES);
        mover.fv("waveSavedSigmas", waveSigma.data(), MAX_WAVES);
        mover.f("mouseXchange", 0.5f);
        mover.f("L2Action", 0.f);
        mover.i("spawnParticles", spawnType);
        mover.f("spawnFraction", SPAWN_FRACTION);
        mover.i("randomSpawnNumber", spawnCount);
        mover.fv("randomSpawnXarray", spawnX.data(), MAX_RANDOM_SPAWN);
        mover.fv("randomSpawnYarray", spawnY.data(), MAX_RANDOM_SPAWN);
        mover.f("pixelScaleFactor", PIXEL_SCALE_FACTOR);
        glDispatchCompute(N / PARTICLE_WORK_GROUP, 1, 1);
        barrier();

        glUseProgram(deposit.id);
        deposit.i("width", W);
        deposit.i("height", H);
        deposit.f("depositFactor", DEPOSIT_FACTOR);
        deposit.i("colorModeType", cfg.colorMode);
        deposit.i("numberOfColorModes", 11);
        glDispatchCompute(W / GRID_WORK_GROUP, H / GRID_WORK_GROUP, 1);
        barrier();

        glBindImageTexture(1, trailA, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RG16F);
        glBindImageTexture(0, trailB, 0, GL_FALSE, 0, GL_READ_ONLY, GL_RG16F);
        glUseProgram(diffusion.id);
        diffusion.i("width", W);
        diffusion.i("height", H);
        diffusion.f("decayFactor", DECAY_FACTOR);
        glDispatchCompute(W / GRID_WORK_GROUP, H / GRID_WORK_GROUP, 1);
        barrier();

        step++;
    };

    for (int i = 0; i < cfg.warmupSteps; i++)
    {
        simulate();
        if (i % 20 == 0)
        {
            glFinish();
            std::cerr << "PROGRESS " << step << " " << totalSteps << std::endl;
        }
    }

    for (int fr = 0; fr < cfg.frames; fr++)
    {
        for (int s = 0; s < cfg.stepsPerFrame; s++)
            simulate();

        glGetTextureImage(display, 0, GL_RGBA, GL_UNSIGNED_BYTE, GLsizei(rgba.size()), rgba.data());
        for (size_t i = 0, n = size_t(W) * H; i < n; i++)
        {
            rgb[i * 3 + 0] = rgba[i * 4 + 0];
            rgb[i * 3 + 1] = rgba[i * 4 + 1];
            rgb[i * 3 + 2] = rgba[i * 4 + 2];
        }
        if (std::fwrite(rgb.data(), 1, rgb.size(), out) != rgb.size())
            fail("failed writing frame (is the consumer still running?)");
        framesDone++;
        if (fr % 5 == 0 || fr == cfg.frames - 1)
            std::cerr << "PROGRESS " << step << " " << totalSteps << std::endl;
    }

    std::fflush(out);
    if (out != stdout)
        std::fclose(out);
    std::cerr << "DONE " << framesDone << std::endl;
    return 0;
}
