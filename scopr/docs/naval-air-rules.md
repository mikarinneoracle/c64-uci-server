# SCOPR NAVAL-AIR rules

These rules apply to the BASIC V2 client and the graphical `scopr.prg`.

## Start and win a match

- In **ATTACK**, you start with a carrier and give the first order. In
  **DEFEND**, the SIM starts with a carrier and takes the first turn.
- An accepted order normally ends the acting side's turn after the radar
  sweep. If a JET starts and wins a dogfight against another JET, its side
  gets another order. This applies to both the player and the SIM. Lost or
  drawn dogfights and engagements against BOMBERs or DRONEs pass the turn
  as usual.
- `SCAN` counts as an order. Display and help commands such as `MAP`,
  `HELP` and `UNITS` leave the turn available.
- The first side to score three HQ hits wins with the default settings.
  Submarine missiles and bomber HQ strikes count toward the same total.

## Sectors and fleets

- Each side reads the map from its own perspective. **S1** is home, **S2**
  is the middle and **S3** is the enemy's home.
- `ADVANCE` and `FALLBACK` move a unit one sector. Falling back from your
  own S1 recalls it and frees its slot. A recalled JET or DRONE returns to
  its reserve.
- Each side can field up to four aircraft and two naval units at once.
  Each side starts with six reserve JETs and six reserve DRONEs.

## JET reserves and air combat

- At the end of every fifth turn it takes, each side gets one JET back in
  reserve, up to six reserve JETs. The player and SIM count their turns
  separately. An extra dogfight order does not advance
  the refill counter.
- A carrier can only move between its home sector and S2. A healthy
  carrier can launch JETs from either sector. A JET can advance one
  sector beyond the sector it launched from.
  When a player JET reaches S3, the SIM can move its home carrier to S2
  and launch from there. A visible player SUB in S2 can block that response.
- `ENGAGE` chooses among visible, available aircraft in the JET's sector.
  Its priority is **JET, then DRONE, then BOMBER**. When several targets
  have the same priority, it chooses the closest.
- A regular JET dogfight gives each side a 40% chance to win and a 20%
  chance that both JETs are lost, including in an opponent's home sector.
  If the initiator's side has at least two ready JETs against one in the
  same sector, the initiator has an 80% chance to win.
- A drone goes down on the first hit. A bomber is damaged on its first hit
  and lost on its second. A damaged bomber can still make an HQ strike
  with its bomb load.

## Detection and HQ attacks

- A DRONE can reveal a hostile SUB in the same sector. `SCAN` (shown as
  **SCAN S1/S2** in the PRG) tracks enemy SUBs currently in S1 or S2 until they
  sink or return to their home sector, S3. Launching an HQ missile also reveals
  the SUB.
- When defending, the SIM aims to keep a DRONE with an unused intercept
  at home (S3 on the player's map). It can deploy a replacement or recall
  its S2 patrol if it cannot deploy one. A spare DRONE can patrol S2 when
  clear. When attacking, the SIM can send its only DRONE on patrol.
- A loaded SUB can launch an HQ missile from S2 or S3. Drones can intercept
  along the route. A missile launched from S3 by a hidden SUB bypasses
  drone interception. A SUB can also torpedo a carrier in the same sector.
- A loaded BOMBER can strike HQ from S3. A healthy BOMBER can attack a
  visible SUB in its own sector. Returning to S1 repairs or reloads units
  that support it.

## Reading unit status

- In BASIC, `*` marks damage and `-` marks a used HQ weapon or drone
  intercept. The radar shows damage first if both apply. `U` or `UNITS`
  shows both marks when applicable and summarizes the SIM contacts visible
  to you by sector.
- In the graphical PRG, select a friendly SUB to see `HQ SPENT` after it
  fires its HQ missile and `EXPOSED` when the SIM can see it. Both labels
  can appear together. Selected BOMBERs show `DAMAGED` and `HQ SPENT`
  independently. The HQ status clears after reloading at home. Selected
  CARRIERs show `DAMAGED` when their flight deck is out of service.

For screen layouts, controls and BASIC commands, see the
[English player guide](scopr-player-guide-en.pdf) or
[Finnish player guide](scopr-player-guide-fi.pdf).
