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
- Either side gets another order if its `SCAN` reveals a previously
  hidden enemy SUB. A scan that finds no new contact ends the turn.
  Display and help commands such as `MAP`, `HELP` and `UNITS` leave the
  turn available.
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
  separately. A dogfight win or a scan that reveals a new contact
  leaves the refill counter unchanged until the acting side ends its turn.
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

- A DRONE detects opposing BOMBERs in the same sector and can reveal enemy
  SUBs. `SCAN` (**SCAN S1/S2** in the PRG) tracks enemy SUBs outside their own
  home sector until they sink or return home. On the player's map, the player
  scans S1/S2 and the SIM scans S2/S3. Firing an HQ missile also reveals a SUB.
  If a scan uncovers a SUB in S2, a ready BOMBER in that sector can use
  `STRIKE` as the follow-up order.
- Either side can move a BOMBER unseen through its own S1 and S2. A
  hostile DRONE in the same sector, arrival in enemy S3, or a successful
  `STRIKE` order against a revealed SUB exposes it. The exposure from
  `STRIKE` lasts until the BOMBER changes sectors. `SCAN` tracks SUBs.
- A loaded SUB fires HQ missiles from S2 or S3. A ready DRONE along the route
  can intercept them. A hidden SUB firing from S3 bypasses interception.
  A SUB can also torpedo a CARRIER in the same sector.
- A loaded BOMBER can strike HQ from S3, even while damaged. A ready DRONE
  at the target HQ intercepts the strike. Either kind of successful HQ
  interception destroys the DRONE and expends the attacking unit's HQ
  payload. Returning home to S1 reloads the SUB or BOMBER and repairs a
  damaged BOMBER.
- The defending SIM uses home-sector DRONEs and JETs to cover HQ. It needs
  a free aircraft slot to deploy a reserve DRONE. After player JETs shoot
  down two newly launched home DRONEs in a row, the SIM changes its plan
  while player JETs still threaten its home sector. The SIM can use a
  concealed BOMBER or SUB to approach the player's HQ.

## Tactical advice

- In the graphical PRG, open **ADVICE/UNITS** during your turn to show the
  tactical hint and inspect contacts. In BASIC, use `HELP` for the hint.
  Both leave your turn available.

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
