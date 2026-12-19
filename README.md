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
