# Event Plugins (Reserved for Phase 2)

Reusable, event-agnostic effect plugins will live in this directory and implement `EventPluginFactory` from [`plugin.types.ts`](./plugin.types.ts).

Planned plugin categories (not yet implemented in Phase 1):

- 2D particle overlays (`tsparticles` wrapper with clean lifecycle teardown)
- 3D GPU particle effects (Three.js `Points` / shader plugins)
- Audio playlist controller (abstracting `useChristmasSound`)
- Theme / CSS token injector
- Greeting / seasonal banner overlay
- Corridor flypast / animated prop plugins

No mock plugins are shipped in Phase 1.
