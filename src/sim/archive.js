/* ===================================================================
           1B. MISSION ARCHIVE (LOCALSTORAGE HISTORY OF PAST ATTEMPTS)
           =================================================================== */
export const MissionArchive = (function createMissionArchive() {
    const STORAGE_KEY = 'regolith_first_step_mission_archive_v1';
    const AWARDS_KEY = 'regolith_first_step_mission_awards_v1';

    function load() {
        try {
            const raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    function saveList(list) {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 50)));
        } catch {
            // Ignore quota/storage errors in restricted environments
        }
    }

    function loadAwards() {
        try {
            const raw = window.localStorage.getItem(AWARDS_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    function recordAward(award) {
        if (!award || !award.id) return loadAwards();
        const list = loadAwards();
        if (!list.some((a) => a.id === award.id)) {
            list.push({
                id: award.id,
                tier: award.tier || 1,
                code: award.code || `T${award.tier || 1}`,
                title: award.title || award.badge || award.id,
                siteCode: award.siteCode || 'LZ-01',
                siteName: award.siteName || 'South Pole Rim',
                earnedAtISO: award.earnedAtISO || new Date().toISOString(),
                earnedAtMet: Math.max(0, Number(award.earnedAtMet) || 0),
            });
            list.sort((a, b) => (a.tier || 0) - (b.tier || 0));
            try {
                window.localStorage.setItem(AWARDS_KEY, JSON.stringify(list));
            } catch {
                // Ignore quota errors
            }
        }
        return list;
    }

    function formatDateShort(date) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const hh = String(date.getHours()).padStart(2, '0');
        const mm = String(date.getMinutes()).padStart(2, '0');
        return `${months[date.getMonth()]} ${String(date.getDate()).padStart(2, '0')} · ${hh}:${mm}`;
    }

    function recordRun(entry) {
        const now = new Date();
        const item = {
            id: `${now.getTime()}-${Math.floor(Math.random() * 1000)}`,
            dateISO: now.toISOString(),
            dateLabel: formatDateShort(now),
            siteName: entry.siteName || 'South Pole Rim',
            siteCode: entry.siteCode || 'LZ-01',
            difficulty: entry.difficulty || 'Standard',
            outcome: entry.outcome || 'Mission Ended',
            isFailure: Boolean(entry.isFailure),
            metSeconds: Math.max(0, Number(entry.metSeconds) || 0),
            peakPopulation: Math.max(1, Number(entry.peakPopulation) || 1),
            rocketsChartered: Math.max(0, Number(entry.rocketsChartered) || 0),
            awards: Array.isArray(entry.awards) ? entry.awards.slice() : [],
        };
        const list = load();
        list.unshift(item);
        saveList(list);
        return item;
    }

    function clear() {
        try {
            window.localStorage.removeItem(STORAGE_KEY);
            window.localStorage.removeItem(AWARDS_KEY);
        } catch {
            // Ignore storage errors
        }
    }

    return { load, recordRun, loadAwards, recordAward, clear };
})();