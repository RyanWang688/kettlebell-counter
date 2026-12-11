# Test report · v0.1.0-preview

Fixtures in repository tests are for development and regression. They are not an independent estimate of recognition accuracy. A test harness may substitute controlled landmarks to exercise a live hidden MediaStream and downstream flow. Keyboard simulation is a separate mode.

| Test | Reproduce |
| --- | --- |
| Existing swing, pose and lift regressions plus combat, safety and retargeting inputs | node --test coach.test.mjs tracking.test.mjs quest-motion.test.mjs embodiment/core.test.mjs |
| Chromium mobile layout, simulation, camera frame advancement and freeze, landscape fallback | Install Playwright Chromium and run node --test embodiment/browser.test.mjs |
| Manual developer metrics | Open embodiment.html?debug=1 and inspect render rate, inference rate and rolling P95 values |

## Release checklist

Target precision, recall, independent duplicate rate, supported-device FPS, motion-to-photon latency and thirty-minute real hardware endurance are **NOT VERIFIED**. Physical iPhone Safari, iPhone Chrome and WeChat are **NOT VERIFIED**. Separate the current sample conditions from any future field assessment.
