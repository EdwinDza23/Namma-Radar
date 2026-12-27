# Christmas Event Module (Phase 1 Boundary)

The existing production Christmas Mode implementation remains intact in `src/features/christmas/` during Phase 1 to guarantee zero regressions.

Its declarative configuration mirror is stored in `src/events/configuration/events.json` (with `status: "disabled"` and `activationMode: "manual"` matching the default-off behavior).

Migration of `src/features/christmas/` into reusable plugins and a thin `christmas` event definition is deferred to Phase 2+. See `docs/events-studio/PHASE_1_FINAL_REPORT.md` for the full audit and recommended migration sequence.
