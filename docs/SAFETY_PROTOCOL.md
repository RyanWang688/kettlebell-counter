# Safety protocol

The Guardian owns admission to combat. Its states are READY, CALIBRATING, ACTIVE, LOW_CONFIDENCE, TRACKING_LOST, REST_REQUIRED, USER_PAUSED and SAFETY_STOP. Every accepted action must be fresh, observable and from the active input mode.

If observations degrade, pending reps reset immediately. A video freeze or missing samples triggers the watchdog. The player must be visible and stable again before a new attempt. Explicit pauses stop the camera and preserve combat progress. A safety stop ends the session and releases the stream. Returning from a hidden tab requires explicit resumption.

Between moves, the game asks the player to put the bell down, offers an untimed wait once the minimum transition window elapses, and requires confirmation before changing the move. The wait is a game gate, independent of individual recovery needs. No move requires jumping, an overhead lift, a timed dodge, or changing load. The player can stop for pain, dizziness or discomfort at any time.

The system observes posture and qualifying movement phases. A monocular camera cannot measure actual load, joint forces, physiological fatigue or injury. Low confidence never grants damage or real progress. The fallback renderer uses the same gate.
