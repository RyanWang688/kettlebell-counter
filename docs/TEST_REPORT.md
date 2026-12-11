# Test report · v0.1.0-preview

Fixtures in repository tests are for development and regression. They are not an independent estimate of recognition accuracy. A test harness may substitute controlled landmarks to exercise a live hidden MediaStream and downstream flow. Keyboard simulation is a separate mode.

| Test | Reproduce |
| --- | --- |
| Existing swing, pose and lift regressions plus combat, safety and retargeting inputs | node --test coach.test.mjs tracking.test.mjs quest-motion.test.mjs embodiment/core.test.mjs |
| Chromium mobile layout, simulation, camera frame advancement and freeze, landscape fallback | Install Playwright Chromium and run node --test embodiment/browser.test.mjs |
| Manual developer metrics | Open embodiment.html?debug=1 and inspect render rate, inference rate and rolling P95 values |

## Release checklist

Target precision, recall, independent duplicate rate, supported-device FPS, motion-to-photon latency and thirty-minute real hardware endurance are **NOT VERIFIED**. Physical iPhone Safari, iPhone Chrome and WeChat are **NOT VERIFIED**. Separate the current sample conditions from any future field assessment.

## Run recorded before private preview · 2026-12-11

- Node regression suite: **28 passed**. This includes 5 adventure state, motion and safety tests, plus 23 existing tests for free training and the original quest.
- Local Windows Chrome with software WebGL: **4 browser cases passed**. A 390 × 844 iPhone-sized emulation completed all 10 simulated actions and both pauses, with 40 render FPS in the sampled window. A 780 × 390 landscape Canvas fallback completed a hit.
- Hidden-camera recovery case: moving synthetic MediaStream frames and injected landmark sequences produced one 34-point attack. Freezing the camera stopped damage and the safety button ended the track. Sampled render rate was **22 FPS** with 21 injected samples per second. P95 sample-to-render request was **72 ms** and P95 event-to-render request was **39 ms**. Sample latency includes an injected model, so it is a pipeline check rather than an estimate of real camera-to-display performance.
- Separate reference-video case: the real MediaPipe worker processed **151 unique frames** in 13.5 seconds using one looping side-view kettlebell swing clip from MuscleWiki. The hidden video opacity was **0**, and 4 real-model action events passed the swing gate. Observed throughput was **11.2 inference FPS** and sample P95 **94 ms** on this test host. The short run reused one clip without independent annotation. It cannot establish precision, recall or device performance. Numerical throughput in the reference-video run fell below the 20–30 FPS target.
- Public fixture source: [MuscleWiki side-view kettlebell swing](https://musclewiki.com/exercise/kettlebell-swing). The clip is fetched by the QA operator and excluded from the demo. For fixture QA place it at the served root as `validation-swing.mp4`, stage the model assets and run with `KETTLE_REFERENCE_VIDEO=1`.

### v0.1.1 · Frozen iOS media clock

The camera now checks a small decoded-image fingerprint on Apple mobile paths. It can keep processing changing pixels with a static HTML media clock, and an unchanged video surface cannot supply new repetitions to the safety gate. Automated tests disable video frame callbacks and pin the media clock to zero while the stream is moving. Physical iPhone Safari, Chrome and WeChat stay **NOT VERIFIED**.

### v0.1.2 · Covered game sensor

Chromium passed the zero-media-clock test. The first WebKit attempt did not reach calibration completion with a 2-pixel transparent element. The current version keeps an inline video surface laid out behind a separate opaque scene layer. The optional calibration control is the only way to raise that surface above the game. Physical device verification remains separate.
