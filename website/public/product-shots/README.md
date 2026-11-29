# Product shots

The homepage workflow follows Atlas Weekends, a working travel app. The
recording starts in the real Zana New Chat composer. A scripted agent writes
both versions of the app, which visitors see in the actual side-panel preview.

The recording spec is [demo-atlas-weekends.spec.ts](../../../e2e/demo-atlas-weekends.spec.ts).
Set `ZCC_E2E_RECORD_VIDEO` to an absolute capture directory and run
`pnpm test:e2e:only -- e2e/demo-atlas-weekends.spec.ts` against a built app.
The app source and photography credits are in the
[Atlas Weekends fixture](../../../e2e/fixtures/atlas-weekends/README.md).

`atlas-weekends.mp4` is a silent edit from this capture. It gives each chapter
time to read and holds the finished itinerary at the end. The standalone MP4
begins with the standard light Zana intro. The homepage starts at 3.5 seconds,
with chapter markers at 11.9 and 19.5 seconds. The WebPs provide manual and
reduced-motion views from the same recording.

`docs/assets/product-demo.gif` is a captured tour for the repo README.
`agents-board.gif` remains available for surfaces that need a motion still.

If you recapture a GIF, shoot at 2x with no customer data, access tokens,
personal paths, private repositories, or terminal history visible. Keep
important details inside the central 80% of the frame.
