# Crew Roster

A Foundry VTT module (v13+) for tracking the soldiers travelling with the party.

- **Roster window**: add nameless soldiers in bulk, or named ones. Named soldiers can be assigned to a player character and given a short description. Search, kill/revive, show or hide the fallen.
- **Tokens**: drag a soldier's portrait onto the map to place a token. Give them an image by clicking the portrait; without one they get a colour-coded soldier badge and their name shown on the token. Each soldier gets one linked actor in a "Crew" actor folder.
- **Wheel of Fortune**: spins across the living soldiers (optionally nameless only) and lets you kill or spare whoever it lands on. A death is announced in chat and the token is marked dead.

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
