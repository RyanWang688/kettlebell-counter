# Demo acceptance criteria

| Gate | Evidence expected |
| --- | --- |
| Invisible gameplay camera | In gameplay the video has zero opacity and no preview, yet its media clock advances |
| Continuous embodiment | Responsive pose changes during each supported action, with planted feet and a stable grip |
| Safe release | One attack per valid discrete event. Missing or frozen input cannot reduce enemy HP |
| Complete demo | Start, calibrate, learn, three encounters, two rests, two Boss phases and victory |
| No-camera mode | Explicit label, keyboard/touch interaction, no camera permission and no real progress write |
| Fast response | P95 sampled frame to present request ≤200 ms, event to present request ≤150 ms |
| Mobile quality | 30–60 FPS rendering and 20–30 inference FPS on physically verified supported devices |
| Recognition validity | Precision ≥98%, recall ≥95%, duplicate rate ≤1% on labeled independent clips |
| Long run | Thirty minutes on representative Chrome, Safari and applicable embedded browser hardware |
| Release | Branch tests plus independent device, exercise, safety and accessibility gates before production promotion |

Browser timings are measured from application timestamps. End-to-end physical latency requires external capture. Scripted landmark tests and prerecorded video count as separate evidence from actual mobile or training trials.
