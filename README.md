# game-kit

Code shared by the Astrobytes game-night apps: connecting phones, saved games, and the screens every game has.

Each game loads these files from `https://astro-bytes.github.io/game-kit/v1/`, so a fix here reaches every game at once.

- `v1/core.js`: connections between phones, joining, saved games and common screens
- `v1/avatars.js`: the forty avatars
- `v1/style.css`: the common look. Each game sets its own colors.
- `v1/offline.js`: Save for offline. It lists every file a saved phone keeps, and each game's `sw.js` loads it.
- `v1/scan.js` and `v1/jsqr.min.js`: joining by scanning codes when there is no internet. Loaded only when needed. The camera picture never leaves the phone.
- `index.html`, `night.js`: the Game Night page, which saves all ten games and works as a Home Screen app
- `v1/qrcode.js`, `v1/peerjs.min.js`: third-party libraries, see `THIRD-PARTY.txt`

A change that would break a game goes in a new folder (`v2`), and games move over one at a time.

Everything here is public. Never add keys, passwords or anyone's personal details.

© 2026 Astrobytes. All rights reserved.
