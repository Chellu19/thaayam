# Thaayam — family board

A shared 7×7 Thaayam board you can play across countries with a room code or invite link.
It's a static site (no server of our own): devices connect directly to each other with
WebRTC through PeerJS's free public broker. The host's browser holds the game.

## What we built
- **Rooms:** create a room → share the 5-letter code or invite link → others join from any browser/phone.
- **Live board:** everyone sees the same coins; each person taps "I'm this" to take a colour.
- **Rules built in:** 1–4 sides, 1–6 coins each, shells roller or type in a real roll,
  chaining on 1/5/6/12, spawning with 1 (first) then 1/5, cutting, kuththaattam, exact finish.
- **Fix board:** move any coin anywhere by hand, give the turn to anyone, undo.
- **Survives refreshes:** the host can reload and pick up where it left off; if the host
  disappears, a guest can carry on hosting from its own copy.

## Rules as implemented
- Path: start at the middle of your edge → anticlockwise round the outer ring (24) →
  clockwise round the middle ring (16) → anticlockwise round the inner ring (8) → centre.
- Safe squares (✕): the four start squares and the centre. No cutting there.
- Option (on by default): you must cut once before your coins can go into the middle ring; until then they loop the outer ring.
- Rolls of 1, 5, 6, 12 roll again; 2, 3, 4 end the rolling. Then each roll is used by one coin.
- Nothing moves until you've used a 1 to bring out your first coin. After that, while coins are waiting, every 1 and 5 must bring one out.
- Landing on opponents on a non-safe square sends them all back. Cutting earns one extra turn (kuththaattam), however many you cut.
- Coins must land exactly on the centre. Rolls that can't be used are lost and the turn ends.

## Develop
```
npm test                       # rules tests
python3 -m http.server 8765    # then open http://localhost:8765
```
