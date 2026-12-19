# Glyph Garden

A browser new-tab page where calm scenes and animals made of keyboard characters live in habitats
that change with the time of day. Click to send a wave along the shore, feed the koi, or tap the
fireflies.

Every animal is drawn as a grid of small tiles, each holding a character like `#`, `%` or `/`.
The koi swim like real fish: their body bends along the path they take, a swimming wave runs from
head to tail, and they alternate between bursts of tail beats and gliding.

Works in Chrome, Brave, Edge and other Chromium browsers, and in Firefox.

**Try it in your browser:** [glyph.cosmo030.com](https://glyph.cosmo030.com) (no install needed)

**Install:** [Chrome Web Store](https://chromewebstore.google.com/detail/cekmbhnigpmoekpfgagcaomeglcabbhf)
(also for Brave and Edge). The Firefox add-on is in review.

## Features

- **Scenes**: each habitat is a scene with its own creatures, look and greeting lines. Click the scene
  name at the bottom left, or press the left and right arrow keys, to step through the Shore, the
  Pond and the Meadow. The scene you pick is remembered.
- **Shore** (default): a calm, top-down view of ocean waves reaching a diagonal beach shoreline,
  drawn purely from coloured ASCII characters on a dark canvas. Slow swells peel gently along the
  coast, break into lacy white-and-aqua seafoam, and leave a dark wet-sand strip that slowly dries
  back into warm stippled sand. Colours shift with the clock from moonlit night to warm golden hour.
  Click anywhere to send a gentle wave toward that stretch of shore.
- **Night meadow**: a clear, starry sky over rolling hills and a field that runs to the horizon, with
  gusts of wind rolling through the grass and now and then a shooting star. The sky follows the
  clock (dusk, deep night, a warm line before dawn), the stars and a faint Milky Way drift slowly, and
  the moon shows its real phase. Small fireflies drift
  over the field, tiny in the distance and larger up close. Each one flashes on its own
  cycle, and neighbours nudge each other, so over half a minute or so they fall into flashing waves
  and groups. Tap near them to make the nearby ones flash.
- **Koi pond**: schooling koi in five colour types. Click to drop food: nearby fish startle away from
  the splash, then race back to eat and grow a little.
- **Tune panel**: every number in the simulation is a live slider. Settings save automatically,
  and you can copy and paste them as presets.
- **Fast**: a WebGL2 renderer draws every cell in a single draw call, the simulation creates no
  garbage while running, and everything pauses while the tab is hidden.
- **Private**: no network requests, no analytics. See [Privacy](#privacy).

Coming next: more scenes. Butterflies, jellyfish, dragonflies, frogs, cranes and crabs are planned.

## Install from source

You need [Node.js](https://nodejs.org/) 22 or newer.

```bash
git clone https://github.com/cosmo030/glyph-garden.git
cd glyph-garden
npm install
npm run build
```

Then load it into your browser:

- **Chrome, Brave, Edge**: open `chrome://extensions` (or `brave://extensions`), turn on **Developer mode**,
  click **Load unpacked** and choose the `.output/chrome-mv3` folder.
- **Firefox**: run `npm run build:firefox`, open `about:debugging#/runtime/this-firefox`, click
  **Load Temporary Add-on** and choose any file in `.output/firefox-mv2`.

Open a new tab.

## Development

| Command                 | What it does                                                 |
| ----------------------- | ------------------------------------------------------------ |
| `npm run dev`           | Opens Chrome with the extension loaded and live reload       |
| `npm run dev:firefox`   | The same in Firefox                                          |
| `npm run preview:serve` | Runs the page as a normal website (handy for testing phones) |
| `npm run build`         | Builds the Chrome extension into `.output/chrome-mv3`        |
| `npm run build:firefox` | Builds the Firefox add-on into `.output/firefox-mv2`         |
| `npm run zip`           | Creates store-ready zips for both browsers                   |
| `npm run icons`         | Redraws the icon PNGs from `art/icon.svg`                    |
| `npm run store:assets`  | Retakes the store screenshots and promo images               |
| `npm run check`         | Type-checks and checks formatting (what CI runs)             |
| `npm run format`        | Formats all files with Prettier                              |

How the code is organised, and how to add a parameter or a new animal:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Privacy

Glyph Garden collects nothing and sends nothing anywhere. The full policy is in
[PRIVACY.md](PRIVACY.md).

- It asks for two permissions: `storage`, to save your Tune settings on your device, and `search`, so the
  search box uses the search engine you already chose in your browser.
- It makes no network requests of its own.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a
security problem, see [SECURITY.md](SECURITY.md).

## Credits

Inspired by a short video of ASCII animals on a new-tab page by stephenz.mp4. This is an independent
implementation; no code was copied.

## License

[MIT](LICENSE) © 2026 cosmo030
