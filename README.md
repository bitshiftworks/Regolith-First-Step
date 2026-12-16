# REGOLITH: FIRST STEP

A hard-sci-fi lunar surface survival and colony-building simulation built with vanilla JavaScript, HTML5 Canvas 2D, and procedural Web Audio. Guide a solo astronaut from initial EVA hardware recovery through a 72-hour lunar night survival window and into a 30×30 automated outpost.

---

## Mission Phases

### 1. Landing Site Commitment
Select one of three lunar landing zones, each with distinct solar cycles, thermal cooling rates, communications multipliers, and Apollo-inspired regolith lighting:
* **South Pole Rim (Standard):** Near-continuous polar sunlight (`polar` cycle) with moderate thermal decay.
* **Mid-Latitudes Mare (Challenging):** Full day/night solar cycles requiring battery storage and active thermal management.
* **Far Side Basin (Extreme):** Harsh radiation exposure, steeper cooling curves, and tighter EVA suit reserves.

### 2. Lunar Surface EVA (Prologue)
Step out of the Lunar Lander onto randomized, crater-free surface terrain to reboot dormant precursor infrastructure before suit reserves run dry:
* **Umbilical Perimeter:** Return within the Lander's tether radius at any time to recharge suit Power and O2.
* **Salvage & Restore:** Recover an S-band Transceiver Module from Debris Field `WRCK-09` to repair the High-Gain Comms Dish (`HGA-04`), and bring Mining Bot `MNR-01` and Survey Bot `SRV-02` back online.

### 3. Resupply Manifest & Hunker Down (72-Hour Survival)
Charter Launch #1 cargo within fairing mass and volume limits, then survive 72 simulated hours until the supply pod touches down:
* **Cabin Bus Management:** Cycle the Cabin Heater (`HIGH` / `LOW`), Earth Comms (`ACTIVE` / `STANDBY`), and O2 Scrubber (`NORMAL` / `ECO`) to prevent battery exhaustion, asphyxiation, or cabin freeze.
* **Surface EVA Maintenance:** Step outside during the countdown to brush electrostatic regolith dust off the Lander's photovoltaic wings and plant the laser **Landing Beacon** on flat regolith outside crater rims to guide supply pod touchdown.

### 4. Tactical Grid Base Builder
Expand from a **20×20** landing sector into a **30×30** lunar outpost:
* **Orbital Fog of War & Recon:** Dispatch `SRV-02` for 5×5 LiDAR sweeps (plus passive 3×3 trail vision) to uncover **Subsurface Ice Pockets**, **Rich Regolith Veins**, and **Precursor Wreckage**.
* **Colony Infrastructure:** Sinter roads (2.5× rover speed) and construct Inflatable Habitats, Solar Arrays, Battery Banks, Regolith Sinterers, O2 Scrubbers, Hydroponic Domes, Comms Relays, two-step graded Landing Pads, and Maintenance Bays (`REP-01` autonomous repair rover).
* **Crew Bandwidth & Life Support:** Each colonist supports up to 3 active modules. Maintain positive O2, Food, and Bus Power—during brownouts, habitat heaters shut down and cabin temperature decays toward `0.0°C`, triggering hypothermia alerts and frost effects.
* **Space Weather (CME Storms):** Monitor incoming Coronal Mass Ejections, recall rovers inside the Lander perimeter, and engage **Safe Mode / Shield Grid** to prevent electronics surges and radiation wear.
* **Certification Milestones:** Complete four tiered colony milestones to unlock grid expansion, fast-charging capacitors, autonomous maintenance bays, and persistent Mission Archive badges.

---

## Tech Stack & Architecture

* **Rendering:** Zero-dependency HTML5 Canvas 2D engine with offscreen pre-rendered regolith terrain caching, sun-aligned directional vacuum shadows, radial frost/radiation overlays, and viewport culling.
* **Audio:** Procedural Web Audio API synthesizer (`AudioFX`) for EVA footsteps, welding sparks, radar pings, alarms, and thruster cues.
* **Persistence:** Automatic and manual `localStorage` state snapshots (`ActiveSave`) plus cross-run statistics and awards (`MissionArchive`).
* **Tooling:** Vite ES module dev server and production bundler, supporting desktop mouse/keyboard controls and responsive touch input.

```text
├── index.html              # HUD, modals, and phase viewport containers
├── styles.css              # Tactical telemetry styling and alert animations
└── src/
    ├── audio/
    │   └── audio.js        # Procedural Web Audio synthesizer (AudioFX)
    ├── data/
    │   └── config.js       # Landing zones, catalogs, site profiles, milestones
    ├── phases/
    │   ├── prologue.js     # Phase 2 top-down EVA & Apollo terrain generator
    │   ├── hunker.js       # Phase 3 72h survival & supply pod descent
    │   └── builder.js      # Phase 4 20x20/30x30 colony sim & rover AI
    ├── sim/
    │   ├── state.js        # Central reactive GameState store
    │   ├── save.js         # Active run serialization & F5 reload recovery
    │   └── archive.js      # Persistent mission history & milestone awards
    └── ui/
        └── ui.js           # HUD bindings, build bar, inspectors, and modals
```

---

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```
