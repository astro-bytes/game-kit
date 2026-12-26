# game-kit

Code shared by the Astrobytes game-night apps: connecting phones, saved games, and the screens every game has.

Each game loads these files from `https://astro-bytes.github.io/game-kit/v1/`, so a fix here reaches every game at once.

- `v1/core.js`: connections between phones, joining, saved games and common screens
- `v1/avatars.js`: the forty avatars
- `v1/style.css`: the common look. Each game sets its own colors.
- `v1/qrcode.js`, `v1/peerjs.min.js`: third-party libraries, see `THIRD-PARTY.txt`

A change that would break a game goes in a new folder (`v2`), and games move over one at a time.

Everything here is public. Never add keys, passwords or anyone's personal details.

© 2026 Astrobytes. All rights reserved.
