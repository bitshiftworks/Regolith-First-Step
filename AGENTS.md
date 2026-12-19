# Regolith: First Step — Agent Guidelines

## Stack & Commands
- **Repo:** `M:\Scott\Dev\bitshiftworks\Regolith-First-Step`
- **Stack:** React + Vite + TypeScript + Tailwind CSS, deployed to Vercel from GitHub `main`.
- **Verify after every edit:** Run `npx tsc --noEmit` (if not included in build) and `npm run build` before finishing a task.
- **Boundaries:** Do not install/modify `package.json` dependencies, edit `.env*` files, delete existing save keys, or run `git push`/deploy commands unless explicitly requested.

## Save & Firebase Guardrails (Quota Critical)
- Keep `localStorage` as the instant primary save layer. Guests and offline players must be able to play immediately with no sign-in wall.
- Target the shared `bit-shift-works` Firebase project and the `(default)` Firestore database only. Never create named non-default databases (no free tier).
- Never read, modify, or overwrite *Butter Me Up* collections (`users`, `leaderboard`) or its security rules.
- Use namespaced collections only: `profiles/{uid}`, `gamertags/{gamertagLower}`, `regolith_saves/{uid}`, and `regolith_leaderboard/{uid}`.
- Keep each `regolith_saves/{uid}` document well under the 1 MiB Firestore limit (store grid tiles compactly, not as verbose nested per-tile objects).
- **Read/write discipline:**
  - Never write to Firestore on game ticks, animation frames, or continuous intervals. Sync only on explicit saves, major milestones (tier unlocks, launches), or a heavily debounced dirty-state flush.
  - Avoid persistent `onSnapshot` listeners for static/turn-based data; prefer one-time reads and cache results in memory/local state.
  - Always apply `.limit()` to collection/leaderboard queries.
- **Schema migrations:** Whenever changing building footprints, deposit schemas, or save structure, bump `saveSchemaVersion` and handle older `localStorage` saves gracefully instead of crashing on load.

## Architecture & Gameplay Invariants
Preserve these mechanics unless the task explicitly asks to change them:
- Grid tiers scale from `20x20` → `30x30` → `40x40` → `60x60` as tiers unlock.
- Surface craters are unbuildable obstacles that force deliberate road detours.
- Power transmits via distance-limited road power injection.
- Resource production routes through road networks and Cargo Rover hauling to storage buildings (`Silo`, `O2 Tank`, `Water Tank`, `Ag Hangar`) and the hub rather than instant global increments.
- **Tuning centralization:** Place balance constants (storm/micrometeorite intervals and cooldowns, rover battery drain/charge rates, miner yields, power draw) as named constants in one dedicated tuning/config module—avoid magic numbers scattered across components.
- **Rovers:** Track both Survey and Cargo rovers through a unified `homeBuildingId` bay/shelter assignment and battery model (`0–100`) so starter and manufactured bots both dock, shelter, and recharge based on actual energy spent.
- **Hazards:** Route colony-wide solar storms and localized micrometeorites through a shared hazard cooldown/director so disasters do not overlap unfairly.
- **Audio:** Include a user-accessible mute toggle and separate music/SFX volume controls on any Web Audio helper; keep audio loading lazy and non-blocking.

## Lore & Narrative Continuity
- *Regolith: First Step* is the playable prequel connecting into *The Ascent of Terrodyne* and *The Inheritors: Legacy Code*.
- Preserve existing milestone memo tone and continuity (`SURFACE_STATION_CHARLIE`, 9600-baud telemetry, `0xRESET_BMC` technical-debt foreshadowing, and Tier 5 heavy launch pads feeding the Vanguard orbital drydock) unless asked to revise copy.

## Workflow Expectations
- Keep changes minimal and strictly scoped to the current prompt—do not refactor unrelated files.
- For tasks touching Firebase, save schemas, grid collision, or multi-system balance, outline the plan and files to change before editing.
- Summarize every file modified and report the exact result of `npm run build`.

## End-of-Task Git Handoff

After completing any approved change and running verification checks:

- **Do NOT run `git commit` or `git push` yourself.** Leave staging and committing to me.
- **List exact files to stage**, separated clearly into:
  - Modified tracked files in scope
  - New untracked files that must be added (call these out explicitly so deployments don't break on missing imports)
  - Files to leave out (e.g., `.env.local`, out-of-scope/frozen files, or unrelated uncommitted work)
- **Draft a ready-to-run commit block** (`git add` + `git commit -m` with a Conventional Commit title and concise bullets) covering:
  - Concrete behavior, tuning, or UI changes made
  - Exact verification results (`npx tsc --noEmit`, `npm run build`, `git diff --check`, and any read-only `checkJs` sweep run)
