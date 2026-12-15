---
name: demo-video
description: >
  Record a product walkthrough with Playwright and build a narrated, captioned, branded video from it. Use when someone
  asks for a demo video of a feature.
compatibility: macOS or Linux, with ffmpeg (libx264), Python 3.9+ and Node 18+.
---
# Demo video

1. Record the walkthrough: `radar plugin run demo-video record <url>`.
2. Narrate it: `radar plugin run demo-video narrate` (free voices by default; a paid voice only with the requester's approval).
3. Cut and brand it: `radar plugin run demo-video render`. The video lands in `$DEMO_VIDEO_CACHE/out/`.
