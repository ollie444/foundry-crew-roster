# Crew Roster

A Foundry VTT module (v13+) for tracking the soldiers travelling with the party.

- **Roster window**: add nameless soldiers in bulk, or named ones. Named soldiers can be assigned to a player character and given a short description. Search, kill/revive, show or hide the fallen.
- **Tokens**: drag a soldier's portrait onto the map to place a token. Give them an image by clicking the portrait; without one they get a colour-coded soldier badge and their name shown on the token. Each soldier gets one linked actor in a "Crew" actor folder.
- **Wheel of Fortune**: spins across the living soldiers (optionally nameless only) and lets you kill or spare whoever it lands on. A death is announced in chat and the token is marked dead.

- **My Crew panel**: each player sees the soldiers assigned to their characters, with active/inactive (token on the current scene), wounds, XP, and buttons for the d20 action roll, taking the hit for their character, and marking dead. "Take a hit" spins the wheel over that character's active soldiers and wounds the one it lands on. The GM sees the same panel for every character.
- **Wounds**: 1 wound marks the token Bloodied, 2 wounds kills the soldier. Successful action rolls (10+) give 1 XP; failures cost a wound.
- **Levels and scars**: levelling up costs 2^level XP and gives +1 to action rolls plus +1 max HP or +5 damage. Scars are a permanent −1 max HP; at 0 HP a soldier can take a scar instead of dying. Taking the full brunt of a hit for a PC costs wounds equal to the soldier's max HP.
- **Rules guide** window, and an optional whispered reminder in combat (from round 2) with a Take a hit button.

Open it from the people icon in the Token controls, the "Crew Roster" button in the Actors sidebar, or a macro: `game.modules.get("crew-roster").api.open()`.

Only the GM can edit; players get a read-only view.

## Install

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click Install:

```
https://github.com/ollie444/foundry-crew-roster/releases/latest/download/module.json
```

Then enable **Crew Roster** in your world under **Manage Modules**.

## Releasing an update

1. Commit your changes.
2. Bump nothing by hand: just push a tag such as `v0.2.0` (`git tag v0.2.0 && git push origin v0.2.0`), or create a GitHub release with that tag.
3. The Release workflow sets the version, builds `module.zip` and attaches it with `module.json`. Foundry will then offer the update.
