# தாயம் (Thaayam) — family board

A shared 7×7 Thaayam board you can play across countries with a room code or invite link.
It's a static site (no server of our own): devices connect directly to each other with
WebRTC through PeerJS's free public broker. The host's browser holds the game.

## What we built
- **Rooms:** create a room → share the 5-letter code or invite link → others join from any browser/phone.
- **Live board:** everyone sees the same coins; each person taps "I'm this" to take a colour.
- **Teams:** 2–4 people can share a colour and its coins. They take the side's turns in rotation, and each person's rolls count only after their own first 1 (தாயம்), even if a teammate is already in. Sides can be different sizes.
- **Team colours:** pick any colour for each team at setup (colour picker), or change it mid-game by tapping the team's dot.
- **Rules built in:** 2–4 sides, 6–12 coins each, cowrie shells (each 50/50) or two 0–3 dice chosen at setup, or type in a real roll; a chain that already overshoots ends the turn at once,
  chaining on 1/5/6/12, spawning with 1 (first) then 1/5, cutting, kuththaattam (an overshooting kuththaattam undoes the whole turn), exact finish.
- **Sounds:** real recordings, cleaned of background noise: cowrie shells for the shake and the throw, and brass pagadai dice (three knocks in the hand while shaking, then the ringing throw). A coin crossing into the 5×5 square gets a little electric zap. Any recording dropped into `sounds/` (see its README) replaces the built-in sound.
- **Feel:** chalk board on red-oxide floor, wooden pawns, cowries that tumble on every screen, coins that walk the path, a dancing Thanjavur raja and rani on every cut (waving little swords under குத்தாட்டம் for the first cut of a turn, வெட்டு for later ones) and again, crowned, under பழம் when a coin reaches the centre, and synthesized sounds (mute button in the top bar; a chime when it's your colour's turn).
- **Entry markers:** three boost triangles in the team's colour light up where a coin turns into the 5×5 square, just as it crosses.
- **Rules sheet:** a "How to play" button on the home screen and a Rules button in the game's top bar open the full rules, with a map of the path.
- **Fix board:** move any coin anywhere by hand, give the turn to anyone, undo.
- **Survives refreshes:** the host can reload and pick up where it left off; if the host
  disappears, a guest can carry on hosting from its own copy.

## Rules as implemented
- Path (as in the 7×7 Ashta-Kashte diagram): start at the middle of your edge → anticlockwise
  round the outer ring (24) → into the 5×5 square at its corner, clockwise (16) → into the
  3×3 square, clockwise (8) → centre.
- Safe squares (✕): the four start squares, the four corners of the 5×5 square, and the centre.
- A side can't enter the 5×5 square until it has cut someone: its coins choke at any square
  up to the one before the entry corner. If there's nothing left for it to cut (no opponent
  coins in a yard or on the outer ring), it's let in without a cut.
- Rolls of 1, 5, 6, 12 roll again; 2, 3, 4 end the rolling. Then each roll is used by one coin.
- Nothing moves until you've used a 1 to bring out your first coin. Until a side's first 1, any rolls before it in the chain are thrown away (5/6/12 still roll again); the 1 and everything after it are kept. After that, while coins are waiting, every 1 and 5 must bring one out.
- Landing on opponents on a non-safe square sends them all back. Cutting earns one extra turn (குத்தாட்டம், kuththaattam), however many you cut — at most one per turn, so a cut during the extra turn earns nothing more. If the குத்தாட்டம் rolls overshoot (can't all be used), the whole turn is undone — the cut coins go back, any coin that finished that turn goes back, and play passes on.
- Every roll in a turn must be used. Coins must land exactly on the centre; if the rolls can't all be used (e.g. a 12 that would overshoot), the whole turn is skipped and nothing moves. Moves that would leave a roll stranded aren't offered. Since a 1, 5, 6 or 12 always forces another roll (and a chain always ends on a 2, 3 or 4), you can never finish on a chain roll — a coin 6 away can't finish with a 6. The one exception: when the last coin is one step from home and the turn's only roll is a 1, that 1 finishes. Otherwise rolling stops the moment the chain can no longer fit — that includes a side that hasn't cut, whose coins can't go past the 5×5 entry (unless one of this turn's moves could cut someone and open it). With coins still in the yard, the chain is only kept going if a later 1 or 5 bringing a coin out could take the rolls.

## Develop
```
npm test                       # rules tests
python3 -m http.server 8765    # then open http://localhost:8765
```

## Deploy (Render)
`render.yaml` describes a free Render static site. In Render: **New → Blueprint**, pick this
repository, and apply. Every push to the repo's default branch redeploys (the rules tests run first; a failing
test stops the deploy). Share the `*.onrender.com` link — rooms work across countries.
