# Family Jeopardy

## Run it
```
npm install      # first time only
npm start
```
- **Host (your computer, has answers):** http://localhost:3000/host  — only works on this computer
- **TV board (no answers):** http://localhost:3000/tv — open in its own window and cast/share *that* window
- **Phones:** scan the QR on the TV (or type the URL printed in the terminal). Phones must be on the same Wi‑Fi.

First run: allow Node through Windows Firewall or phones can't connect.
If the printed phone URL is wrong, run with `JOIN_IP=192.168.x.x npm start`.

## Playing
Host keys: **Space** open buzzers · **C** correct · **X** wrong · **R** show answer/skip · **B** back to board.
Click a dollar amount on the host board to pick a clue. Wrong answers lose points and the other players can buzz.
Players type a name; typing the same team name on several phones makes them a team (blank = solo).
Use +/− beside a score to fix mistakes. **Remove** a player (or **Remove all players**) sends their phone back to the join screen.

**Daily Double:** one square is hidden at random each game (the host board marks it **DD**). Pick who's playing,
press *Ask their phone for a wager*, and they type it in (or you type it). Max wager = their score or the top board value.

**Final Jeopardy:** once the board is done, press *Start Final Jeopardy*. Everyone wagers on their phone (up to their score),
then *Show the clue* starts a 30‑second timer while they type answers. *Reveal answers*, then for each player
(lowest score first): **① Show answer on TV**, then **② ✓ / ✗**, which reveals their wager and new score.

Phones stay awake by looping a tiny invisible silent video (`public/keepawake.mp4`), because the browser's
wake-lock feature only works on https pages.

## Making a new game
Copy any file in `games/`, edit it, save, then pick it in the host panel and press **Load** (no restart needed).
Or just ask Claude in VS Code: "make me a game about ___".

```json
{
  "title": "My Game",
  "dailyDoubles": 1,
  "categories": [
    { "name": "Category", "clues": [
      { "value": 200, "clue": "The clue players see", "answer": "What you read out" },
      { "value": 400, "clue": "...", "answer": "...", "dailyDouble": true }
    ]}
  ],
  "final": { "category": "Final Category", "clue": "...", "answer": "...", "seconds": 30 }
}
```
`dailyDoubles` (how many to hide at random) and `final` are optional. Mark a clue `"dailyDouble": true` to place it yourself.
