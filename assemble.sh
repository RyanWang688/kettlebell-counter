#!/usr/bin/env bash
# Builds the complete site in dist/. The website and both apps use it.
# Needs: npm install --no-save @mediapipe/tasks-vision@0.10.21
set -euo pipefail
rm -rf dist
mkdir -p dist/audio
cp audio/{zh,en}.{json,mp3} dist/audio/
cp audio/attacks.json audio/music-*.mp3 dist/audio/
node split_voice.mjs audio/zh.json audio/zh.mp3 dist/audio
cp index.html swing.png app.css app.mjs coach.mjs sound.mjs count-voice.mjs download.mjs tracking.mjs vision.mjs account.mjs cloud.mjs records.mjs pose-worker.js dist/
mkdir -p dist/pose-assets
cp node_modules/@mediapipe/tasks-vision/vision_bundle.mjs dist/pose-assets/
cp -R node_modules/@mediapipe/tasks-vision/wasm dist/pose-assets/wasm
for quality in full lite; do
  model="pose_landmarker_${quality}"
  curl -fLsS --retry 2 --max-time 55 "https://storage.googleapis.com/mediapipe-models/pose_landmarker/$model/float16/1/$model.task" -o "dist/pose-assets/$model.task"
done
touch dist/.nojekyll
