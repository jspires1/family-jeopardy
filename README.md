# Family Jeopardy

## Run it

```bash
npm install      # first time only
npm start
```

- **Host (your computer, has answers):** <http://localhost:3000/host> (only works on this computer)
- **TV board (no answers):** <http://localhost:3000/tv>. Open it in its own window, **click it once to turn on sound**, then cast/share *that* window.
- **Phones:** scan the QR on the TV (or type the URL printed in the terminal). Phones must be on the same Wi‑Fi.

First run: allow Node through Windows Firewall or phones can't connect.
If the printed phone URL is wrong, run with `JOIN_IP=192.168.x.x npm start`.

## Playing

Host keys: **Space** open buzzers · **C** correct · **X** wrong · **R** show answer/skip · **B** back to board · **U** undo · **Q** show/hide the join QR.

- Click a dollar amount on the host board to pick a clue. Wrong answers lose points and the others can buzz.
- **Too early:** buzzing before the buzzers open locks that phone out for a quarter second, like the real show.
- **Undo** reverses your last click (a wrong ruling, a score fix, a clue picked by mistake…).
- **Picks next:** whoever answered correctly last picks the next clue (shown on the TV and their phone). Tap 🎯 next to a score to change it.
- Players type a name; the same team name on several phones makes a team (blank = solo).
  Use +/− to fix scores, **Remove** to kick a player.
- **Daily Double:** hidden squares (marked **DD** on your host board). Pick who's playing, press *Ask their phone
  for a wager*, they type it in. Max wager = their score or the board's top value.
- **Double Jeopardy:** when round 1 is done, press *Start Double Jeopardy*. Values double, there are two Daily Doubles,
  and whoever is in last place picks first.
- **Final Jeopardy:** press *Start Final Jeopardy*. Everyone wagers on their phone, *Show the clue* starts a
  30‑second timer while they type answers. Then for each player (lowest score first): **① Show answer on TV**,
  then **② ✓ / ✗**, which reveals their wager and new score.

Sounds are synthesized in the TV's browser (no audio files). Phones stay awake by looping a tiny silent video
(`public/keepawake.mp4`), because the browser's wake-lock feature only works on https pages.

## Auto-host: play along with no one hosting

On the host page, **Auto-host → Turn on** (best before people join). A virtual host (default name Gil Goodwin;
type any name) runs the game:

- The TV reads each clue aloud (click the TV window once so it has sound). Buzzers open when it finishes.
  The voice is [Kokoro](https://github.com/hexgrad/kokoro), an open-source neural voice that runs on this computer
  (`tts.js` + `tts-worker.js`, a separate process so it never slows the buzzers). Pick the voice and press ▶ Try on
  the host page. The model (~310 MB) downloads into `models/` (gitignored) the first time. If it can't run, the TV
  falls back to the browser's built-in voice.
- Phones pick clues: whoever answered last picks; a random player picks first.
- The buzz winner just **says the answer**. Each phone switches its mic on with its first tap, then records the
  answer the moment that player buzzes (no extra tap, iPhones included) and sends it to this computer, where
  [Whisper](https://github.com/openai/whisper) turns it into words (`stt.js` + `stt-worker.js`, separate process;
  the ~80 MB model downloads into `models/` the first time). If a phone can't record, it uses its own speech
  recognition instead. They can also type it. Keep the laptop **plugged in**: on battery, the voice and the
  listening are several times slower. Answers are checked by `judge.js`, which ignores "what is", "the", small slips, and accepts last names.
- Partly right answers ("Adams" for John Adams, one of four states) get one **"Can you be more specific?"**
- After each call, other players can tap **Overrule** for a few seconds. A majority flips it.
- Marked wrong but you were right (or the mic missed it)? Tap **Challenge** on your phone: the others vote
  **Accept** / **No**, and a majority decides.
- Daily Doubles, Double Jeopardy and Final Jeopardy (wagers, clue, reveals and judging) all run by themselves.
- Answers are hidden on the host page, so you can play. Your buttons (Correct/Wrong/Undo…) still work and win.

**Why there's an https link:** phones only let a web page use the mic on https. The server makes its own
certificate (`certs/`, gitignored, never commit it) for the current Wi-Fi address and serves phones on port **3443**.
In auto-host mode the TV's QR code points there. Phones show a "not private" warning once, or skip it forever by
installing the certificate from **/setup** (instructions are on that page). Phones on the plain http link can
still type answers, and see a bar offering the secure link.

## Tests

`npm test` takes under a minute. It checks every game file (loads, pictures exist, the judge accepts each answer, no
repeats), plays games through with fake players, and opens the real pages in Chrome with a fake iPhone and microphone.
It never touches your games or a running server. GitHub runs the same tests on every push.

## Making a new game

Copy any file in `games/`, edit it, save, then pick it in the host panel and press **Load** (no restart needed).
Or just ask Claude in VS Code: "make me a game about ___".

```json
{
  "title": "My Game",
  "categories": [
    { "name": "Category", "clues": [
      { "value": 200, "clue": "The clue players see", "answer": "What you read out" },
      { "value": 400, "clue": "Who is this?", "answer": "Grandma", "image": "grandma-1965.jpg" }
    ]}
  ],
  "double": { "categories": [ "...same format, values 400-2000..." ] },
  "final": { "category": "Final Category", "clue": "...", "answer": "...", "seconds": 30 }
}
```

- `double` and `final` are optional. Values can be left out (they default to 200s, or 400s in Double Jeopardy).
- Daily Doubles are hidden at random (1 in round 1, 2 in Double Jeopardy). Set `"dailyDoubles": 0` to turn them off,
  or mark a clue `"dailyDouble": true` to place one yourself.
- **Picture clues:** put the photo in `games/images/` and add `"image": "file-name.jpg"` to a clue. Pictures show on
  the TV and as a preview on your host screen, never on phones. See `games/images/README.txt`.
