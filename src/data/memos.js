/* ===================================================================
   TERRODYNE CORPORATION · INTERNAL MEMOS & OOB TELEMETRY DISPATCHES
   Playable prequel lore layer for Regolith: First Step.
   =================================================================== */

export const TERRODYNE_MEMOS = Object.freeze([
    {
        id: 'memo_init',
        triggerMilestone: null,
        tier: 0,
        code: 'TD-OPS-00',
        from: 'TERRODYNE LUNAR EXTRACTION DIV.',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'DIRECT S-BAND // 9600-BAUD OOB MIRROR',
        classification: 'OPS DIRECTIVE · MANDATORY',
        subject: 'Touchdown Confirmed — Surface Station Charlie Charter & Mass-Budget Notes',
        body: [
            'Telemetry confirms nominal descent and RTG spin-up at your assigned South Pole sector. Effective immediately, this outpost is logged in corporate ledgers as SURFACE_STATION_CHARLIE.',
            'Your charter is simple: establish positive power and O2 margin, map the immediate 20×20 perimeter, and prepare the site for bulk regolith and cryo-propellant production. Resupply mass is billed directly against division equity—sinter locally wherever possible.',
            'Hardware note from Avionics: to stay 14 kg under TLI mass ceiling, the redundant optical diagnostic bus was pulled prior to fairing encapsulation. Your Lander Hub retains the legacy 9600-baud out-of-band serial relay for emergency baseboard recovery. Do not alter jumper straps; Engineering will rotate it out during Phase II.',
        ],
        telemetryFootnote:
            'OOB_RELAY: 9600-8N1 ONLINE · NODE: SURFACE_STATION_CHARLIE · IMG: TD-BMC-0.9.4-RC',
    },
    {
        id: 'memo_tier1',
        triggerMilestone: 'tier1',
        tier: 1,
        code: 'TD-ENG-01',
        from: 'TERRODYNE INFRASTRUCTURE & FIRMWARE',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'S-BAND UPLINK // PRIORITY',
        classification: 'CLEARANCE · TIER 2 PERIMETER',
        subject: 'First Foothold Certified — 30×30 Clearance & Firmware Deferral Notice',
        body: [
            'Congratulations on certifying Tier 1 stability. Board analysts have authorized your 30×30 telemetry perimeter so surveying can push past the inner rim craters.',
            'Regarding Field Ticket #114 (unauthenticated maintenance opcodes on the 9600-baud OOB telemetry bus): Engineering has reviewed the report and logged a temporary waiver. Keeping the hardcoded 0xRESET_BMC recovery vector active lets Earth flight controllers hard-cycle locked buses without burning crew EVA hours.',
            'A clean-slate firmware rewrite is queued for next fiscal quarter. In the meantime, maintain closed-loop life support and bring bulk storage online.',
        ],
        telemetryFootnote:
            'WAIVER #TD-408: 0xRESET_BMC VECTOR RETAINED ON OOB_SERIAL · REWRITE: DEFERRED (Q4)',
    },
    {
        id: 'memo_tier2',
        triggerMilestone: 'tier2',
        tier: 2,
        code: 'TD-LOG-02',
        from: 'TERRODYNE ASSET MANAGEMENT',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'DEEP SPACE RELAY // ENCRYPTED',
        classification: 'CLEARANCE · TIER 3 PERIMETER',
        subject: 'Closed-Loop Verified — 40×40 Grid Expansion & Standardized Control Stack',
        body: [
            'Sustained zero-warning life support clears Surface Station Charlie for Tier 3 expansion (40×40). Blueprints for the Comms Relay, Power Substation, O2/Cryo Tank, Site Prep, and Guided Landing Pad are now unlocked in your workshop.',
            'To keep substation repeaters and remote hoppers plug-compatible with your Lander Hub, every newly sintered power bus node is flashing the exact same TD-BMC-0.9.4-RC control image. Yes, we know the power-hop limiter trips hard past 12 tiles—budget approved substations, not new silicon.',
            'Expect elevated night thermal draw as your grid spreads out. Build roads, keep Cargo Rovers rolling, and hit your industrial tonnage targets.',
        ],
        telemetryFootnote:
            'BUS_STANDARD: TD-BMC-0.9.4-RC PROPAGATED TO ALL SUBSTATIONS · LEGACY_FLAG: IGNORED',
    },
    {
        id: 'memo_tier3',
        triggerMilestone: 'tier3',
        tier: 3,
        code: 'TD-EXEC-03',
        from: 'TERRODYNE EXECUTIVE OPERATIONS',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'CISLUNAR TRUNK // HIGH PRIORITY',
        classification: 'CORPORATE · VANGUARD PRE-BRIEF',
        subject: 'Industrial Grid Online — 50×50 Clearance & Project Vanguard Allocation',
        body: [
            'Your sintered road network, multi-tank storage suite, and autonomous haulage throughput just moved Surface Station Charlie from "research outpost" to a Tier-A revenue asset. Perimeter clearance is widened to 50×50, with Ag Hangar blueprints and Heavy Crater Grading unlocked.',
            'Between us: the Board did not fund a South Pole industrial hub purely for Mars transit optics. Terrodyne just won the primary structural and propellant supply contract for Project Vanguard—a permanent orbital drydock now laying keel in high cislunar orbit.',
            'Every ton of refined regolith and cracked LH2/LOX you stockpile moves Vanguard ahead of schedule. Keep the extractors fed; we will worry about software debt after orbital assembly is locked in.',
        ],
        telemetryFootnote:
            'CONTRACT_ALLOC: PROJECT_VANGUARD (ORBITAL_DRYDOCK) · PRIORITY: TONNAGE > REFACTOR',
    },
    {
        id: 'memo_tier4',
        triggerMilestone: 'tier4',
        tier: 4,
        code: 'TD-DIR-04',
        from: 'TERRODYNE DEEP-SPACE DIRECTORATE',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'CISLUNAR TRUNK // AUDIT WAIVER',
        classification: 'EYES ONLY · FULL 60×60 CLEARANCE',
        subject: 'Outpost Certified — Heavy Launch Complex Authorized & OOB Audit Closure',
        body: [
            'Full 60×60 perimeter clearance is granted. Maintenance Bay (REP-01) and Heavy Launch Complex blueprints are now live in your build terminal. Site your launch pad well outside habitat blast zones and link a continuous sintered crawlerway from the Hub.',
            'Notice of Closed Audit (#TD-991): Systems Architecture formally requested a full pause on pad construction to strip the legacy 9600-baud telemetry bus and rotate out the 0xRESET_BMC hook before permanent drydock integration. Executive Committee overruled the hold.',
            'Official rationale: once Vanguard Orbital Drydock is self-sustaining, Surface Station Charlie transitions to automated bulk-feeder status. Nobody in fifty years is going to hand-key a 9600-baud reset into a surface relay anyway. Proceed to heavy-lift fueling.',
        ],
        telemetryFootnote:
            'AUDIT #TD-991: CLOSED (OVERRULED) · OOB_9600_RELAY: PERMANENT · VANGUARD_FEED: ARMED',
    },
    {
        id: 'memo_tier5',
        triggerMilestone: 'tier5',
        tier: 5,
        code: 'TD-BRD-05',
        from: 'TERRODYNE BOARD OF DIRECTORS',
        to: 'SITE COMMAND · SURFACE STATION CHARLIE',
        channel: 'VANGUARD ORBITAL DRYDOCK // LIVE RELAY',
        classification: 'ARCHIVE RECORD · CAMPAIGN COMPLETE',
        subject: 'Heavy Liftoff Confirmed — Vanguard Drydock Feed Active & Legacy Code Freeze',
        body: [
            'Tower cleared. Telemetry from high orbit confirms clean booster staging and propellant transfer corridor lock. Your Heavy Launch Complex is now the primary surface-to-orbit logistics spine feeding Vanguard Orbital Drydock assembly.',
            'Per Directorate Charter, Surface Station Charlie firmware, road-bus routing tables, and out-of-band BMC relays are now frozen in production—designated "Legacy Code · Do Not Disturb" so orbital launch cadence never misses a window.',
            'You built the foothold that carried Terrodyne off Earth. Whatever ships roll out of Vanguard decades from now will still be riding on the bones—and the shortcuts—laid down right here in the regolith.',
        ],
        telemetryFootnote:
            'STATUS: VANGUARD_DRYDOCK_FEED_NOMINAL · SURFACE_STATION_CHARLIE: LEGACY_CODE_LOCKED',
    },
]);

export function getMemoByMilestone(milestoneId) {
    return TERRODYNE_MEMOS.find((m) => m.triggerMilestone === milestoneId) || null;
}

export function getUnlockedMemos(completedMilestones = []) {
    const done = new Set(Array.isArray(completedMilestones) ? completedMilestones : []);
    return TERRODYNE_MEMOS.filter(
        (m) => m.triggerMilestone === null || done.has(m.triggerMilestone)
    );
}