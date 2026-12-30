# Family Jeopardy

A Jeopardy-style party game for your living room. The TV shows the board, phones are the buzzers, and one
computer (Windows or Mac) runs it all.

**Setting up:** [Windows](#set-up-a-new-windows-laptop-once) · [Mac](#set-up-a-mac-once) · [Something went wrong](#setup-problems)

## Set up a new Windows laptop (once)

You need Windows 10 or 11, Chrome or Edge, about 2 GB of free space, and internet for the first run.

**Use Command Prompt, not PowerShell.** Press Start, type `cmd`, press Enter. (PowerShell blocks `npm` on a new laptop.)

**1. Install what the game needs.** Paste these one at a time and click Yes if Windows asks:

```bat
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
winget install -e --id Microsoft.VCRedist.2015+.x64
```

The last one is a Microsoft add-on that the host's voice and the spoken answers need. No `winget`? Install them by hand:
[Node.js LTS](https://nodejs.org), [Git](https://git-scm.com/download/win),
[Visual C++ Redistributable (x64)](https://aka.ms/vs/17/release/vc_redist.x64.exe).

**2. Close Command Prompt and open a new one,** or it won't find what you just installed.

**3. Download the game.**

```bat
cd %USERPROFILE%
git clone https://github.com/jspires1/family-jeopardy.git
cd family-jeopardy
npm install
```

`npm install` may mention "vulnerabilities" at the end. That
doesn't stop the game. Don't run `npm audit fix --force`, which can break it.

**4. Start it.**

```bat
npm start
```

- If Windows Firewall asks about Node.js, tick **Private networks** and click **Allow**. Otherwise phones can't connect.
- The first start downloads about 400 MB for the voice and the listening. Before using auto-host, wait until you see
  **Host voice ready** and **Answer listening ready**.

## Set up a Mac (once)

You need a recent version of macOS, about 2 GB of free space, and internet for the first run.

**1. Install Node.js.** Go to [nodejs.org](https://nodejs.org), download the **LTS** installer for macOS, open it, and
click through it.

**2. Get the game.** On [the GitHub page](https://github.com/jspires1/family-jeopardy), click **Code > Download ZIP**.
Double-click the ZIP if it didn't unzip by itself, then move the folder to your home folder or Desktop.

**3. Open Terminal in that folder.** Press Command+Space, type `Terminal`, and press Return. Type `cd` and a space, drag
the game folder onto the Terminal window, and press Return.

**4. Install and start it.**

```bash
npm install
caffeinate -i npm start
```

- `caffeinate -i` keeps the Mac from falling asleep during the game. Keep the lid open and the charger plugged in.
- If the Mac asks whether to let **node** accept incoming connections, click **Allow**. Otherwise phones can't connect.
- `npm install` may mention "vulnerabilities". That doesn't stop the game. Don't run `npm audit fix --force`.
- The first start downloads about 400 MB for the voice and the listening. Before using auto-host, wait until you see
  **Host voice ready** and **Answer listening ready**.

## Start it on game night

Plug the computer in first.

**Windows:** open Command Prompt and run:

```bat
cd %USERPROFILE%\family-jeopardy
npm start
```

**Mac:** open Terminal, type `cd` and a space, drag the game folder onto the window, and press Return. Then run:

```bash
caffeinate -i npm start
```

Leave that window open. Closing it (or pressing Control+C) stops the game and clears the scores. Then open:

- **Host (has the answers):** <http://localhost:3000/host>. Only works on the computer running the game.
- **TV board (no answers):** <http://localhost:3000/tv>. Open it in its own window, **click it once to turn on sound**, then cast/share *that* window.
- **Phones:** scan the QR code on the TV, or type the address shown in that window. Phones must be on the same Wi‑Fi.

**To get the newest games and fixes:** on Windows, run `git pull` and then `npm install` before you start. If you used a
ZIP, download a new one, run `npm install` in the new folder, and move the old `models` folder into it to skip the big download.

## Setup problems

| What you see | What to do |
|---|---|
| `npm.ps1 cannot be loaded because running scripts is disabled` | You're in PowerShell. Use Command Prompt. |
| `'npm' is not recognized` or `'git' is not recognized` | Close Command Prompt and open a new one. If it still happens, repeat step 1 of the Windows setup. |
| Mac: `command not found: npm` | Install Node.js (step 1 of the Mac setup), then close Terminal and open a new one. |
| `Could not read package.json` | You're in the wrong folder. `cd` into the one that contains `server.js`. |
| `Cannot find module` | Run `npm install` in the game folder. Don't copy `node_modules` from another computer. |
| Windows: `The specified module could not be found`, or the voice or listening won't load | Install the Visual C++ Redistributable from step 1 of the Windows setup, then restart the game. |
| **Host voice** or **Answer listening** says "unavailable" | Close the game and run `npm start` again. If that doesn't help, check the internet, delete the `models` folder, and run `npm start` again. |
| `EADDRINUSE` | The game is already running in another window. Close that one first. |
| The laptop works but phones can't connect | Use the same Wi‑Fi (not a guest network). **Mac:** in System Settings > Network > Firewall > Options, set **node** to allow incoming connections. **Windows:** search for "Allow an app through Windows Firewall" and tick **Private** for Node.js. Then set your Wi‑Fi network to **Private** in Settings > Network & internet. |
| The phone address is wrong (common with a VPN) | Turn off the VPN, or set the computer's real address and start again. Windows: `set JOIN_IP=192.168.x.x`, then `npm start`. Mac: `JOIN_IP=192.168.x.x npm start`. |
| Phones show a security warning again | Each computer makes its own certificate. Open **/setup** on the phone again, or continue past the warning. |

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
