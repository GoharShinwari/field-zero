# Shadow Clones

## Distributed consciousness

The player inhabits one of several physical bodies. Manifested clones have their own location, health, movement and command state. Inhabit changes which body receives player input. Exchange instead trades locations while the active identity stays with its original body. Observation moves the viewpoint to a selected body. It can lead into Inhabit. A released body can stay idle, sleep, follow or hold its position.

The current standalone mode supports nearby and aimed manifestation, selection, observation, movement mirroring, recall and rejoin. The Consciousness Network panel manages clone intent and an emergency reserve. With emergency succession enabled, a living body can take over on the active body's defeat. Inspect the implementation in [shadowClones.ts](../../game/src/shadowClones.ts) and controls in [gameplay](../../docs/gameplay/GAMEPLAY.md).

Connected bodies have stable actor identities across Inhabit and Exchange. Time restores the active body and the network's historical membership, reserve, health, scale, intents and selective freeze. Dormant bodies crouch on the ground, stay physically present and wake on disturbance when that setting is enabled.

## Invariants and follow-up

- Distinguish identity, world pose, physical collider handle, and active player controller ownership. Inhabit currently promotes the target pose into the player controller and reconstructs the old body as an inactive clone. Preserve scale, momentum, health and identity at this boundary.
- Observation should leave both poses intact. Validate local clearance on manifestation, relocation and exchanges. Body counts and handles must remain consistent after rejoin and reset.
- Regression scenarios include succession after stacking impacts, loaded-room exchange, time rewind and restoration with clones present, command behavior across blocked routes, and mode switches with dormant bodies. Broader combined-ability behavior remains a follow-up.
