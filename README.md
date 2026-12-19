# Family Jeopardy

## Run it
```
npm install      # first time only
npm start
```
- **Host (your computer, has answers):** http://localhost:3000/host  — only works on this computer
- **TV board (no answers):** http://localhost:3000/tv — open in its own window and cast/share *that* window
- **Phones:** scan the QR on the TV (or type the URL printed in the terminal). Phones must be on the same Wi‑Fi.

First run: allow Node through Windows Firewall (Private networks) or phones can't connect.
If the printed phone URL is wrong, run with `JOIN_IP=192.168.x.x npm start`.

## Playing
Host keys: **Space** open buzzers · **C** correct · **X** wrong · **R** show answer/skip · **B** back to board.
Click a dollar amount on the host board to pick a clue. Wrong answers lose points and the other players can buzz.
Players type a name; typing the same team name on several phones makes them a team (blank = solo).
Use +/− beside a score to fix mistakes.

## Making a new game
Copy `games/christmas.json`, edit categories/clues/answers, save, then pick it in the host panel and press **Load**
(no restart needed). Any number of categories and clues per category works; `value` is the dollars.
