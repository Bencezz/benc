# Darts practice

A phone web page for practising darts. Type a number, point the camera at the board, and it records where each dart lands: hit rate, distance from the target, grouping and which way you drift.

- `index.html`: the app
- `vision.js`: finds each dart by comparing camera frames
- `tests/e2e.js`: practice sessions against a simulated camera and board (`node tests/e2e.js`, needs Playwright)

The camera needs an `https://` address (or `localhost`). Video is processed on the phone and never uploaded.
