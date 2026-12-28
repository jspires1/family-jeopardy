# Family Jeopardy: rules for making games

## Played games are archived, never replayed
- Played games live in `games/archive/`. The server lists only `games/*.json`, so archived games leave the host's list.
- The host archives a game with **"Mark as played"** on the host page. The button is highlighted at the end of a game.
  It moves the file into `games/archive/` and rewrites `games/used-answers.txt`.
  While that game is still loaded, **"↩ Undo"** puts it back. After that, move the file back by hand.
- That move isn't committed to git automatically. At the start of any session, check `git status`
  and commit and push any archived games you find.

## Practice game
- `games/test.json` (`"test": true`) is a small practice game for trying features. It is never archived and the repeat checker ignores it, so it may reuse any answer. Keep its clues trivially easy.

## No repeats across games, ever
The rule covers played and unplayed games. "We play multiple games a night."
- An answer may appear only once across ALL games, archived ones included.
- A game's clue must not name another game's answer. For example, don't ask for "Dunder Mifflin" in one game
  and "the show set at Dunder Mifflin" in another.
- `games/used-answers.txt` lists every answer used so far. Read it before writing new clues.
- Before committing a new or edited game, run `npm run check`, which is `node tools/repeats.js`.
  It must report **0 repeat(s)**. Fix any repeat in the unplayed game. Never edit archived games.
  - To check a draft that isn't in `games/` yet: `node tools/repeats.js path/to/draft.json`.
  - `tools/repeats-ok.txt` lists words that may be *mentioned* in other clues as context, such as places,
    nationalities and months. They still can't be an answer twice. Keep it short, and fix real repeats instead.

## Clue writing
- Write original clues. Don't quote song lyrics. Don't copy real aired episodes or sketches.
- No racist or anti-gay punchlines.

## Code changes
- Run `npm test` before pushing. GitHub runs it again on every push (`.github/workflows/test.yml`), plus the repeat check.
- When the auto-host makes a wrong call in a real game, add it to the table in `test/judge.test.js` first, then fix `judge.js`.
  Every call it makes is printed in the server's window after the clue ("wrong: heard … for …").
- Fixing a bug means adding a test that fails without the fix. Test servers come from `test/helpers.js`.

## Other
- For trying things by hand, use a separate server: `PORT=3001 node server.js`. If it will archive games, also set
  `GAMES_DIR` to a copy of `games/`.
  Never touch the real server's players.
- Don't commit sound files or `certs/` (the https certificate's private key); both are gitignored. Don't add autosave-to-disk.
