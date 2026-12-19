import { LANDING_ZONES } from '../data/config.js';
import { AudioFX } from '../audio/audio.js';
import { GameState } from '../sim/state.js';
import { OrbitRenderer } from '../render/globe.js';
import { PrologueEngine } from '../phases/prologue.js';
import { HunkerDownEngine } from '../phases/hunker.js';
import { BaseBuilderEngine } from '../phases/builder.js';

/* ===================================================================
6. UNIFIED CANVAS & POINTER ROUTER (DESKTOP + IPAD TOUCH)
=================================================================== */
export const ViewportController = (function createViewportController() {
    const stage = document.getElementById('viewport-stage');
    const canvas = document.getElementById('viewport-canvas');
    const ctx = canvas.getContext('2d');

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let pendingResizeRaf = 0;

    function measureViewport() {
        const rect = stage ? stage.getBoundingClientRect() : null;
        const vv = window.visualViewport;
        const fallbackW =
            (vv && vv.width) ||
            document.documentElement.clientWidth ||
            window.innerWidth ||
            320;
        const fallbackH =
            (vv && vv.height) ||
            document.documentElement.clientHeight ||
            window.innerHeight ||
            480;
        const measuredW = rect && rect.width > 1 ? rect.width : fallbackW;
        const measuredH = rect && rect.height > 1 ? rect.height : fallbackH;
        return {
            w: Math.max(1, Math.round(measuredW)),
            h: Math.max(1, Math.round(measuredH)),
        };
    }

    function resize() {
        const dims = measureViewport();
        width = dims.w;
        height = dims.h;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        const pixelW = Math.max(1, Math.floor(width * dpr));
        const pixelH = Math.max(1, Math.floor(height * dpr));
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        OrbitRenderer.computeLayout(width, height);
        PrologueEngine.computeView(width, height, dpr);
        BaseBuilderEngine.computeView(width, height, dpr);
    }

    function scheduleResizeAndRedraw() {
        if (pendingResizeRaf) cancelAnimationFrame(pendingResizeRaf);
        pendingResizeRaf = requestAnimationFrame((ts) => {
            pendingResizeRaf = 0;
            resize();
            render((ts || performance.now()) / 1000);
        });
    }

    const builderGesture = {
        activePointers: new Map(),
        isPanning: false,
        didPinch: false,
        downX: 0,
        downY: 0,
        lastX: 0,
        lastY: 0,
        prevPinchDist: 0,
        prevPinchMidX: 0,
        prevPinchMidY: 0,
    };

    function resetBuilderGestures() {
        builderGesture.activePointers.clear();
        builderGesture.isPanning = false;
        builderGesture.didPinch = false;
        builderGesture.prevPinchDist = 0;
        canvas.classList.remove('is-dragging');
    }

    function syncOrbitCursorCoords(mx, my, hit = null) {
        const surface = OrbitRenderer.screenToSphere(mx, my);
        if (surface) {
            GameState.orbit.cursorLatDeg = surface.latDeg;
            GameState.orbit.cursorLonDeg = surface.lonDeg;
            GameState.orbit.hoverCrater = OrbitRenderer.findNamedCraterAt(mx, my);
            canvas.classList.toggle('is-targeting', Boolean(hit));
            return;
        }

        canvas.classList.remove('is-targeting');
        GameState.orbit.hoverCrater = null;
        const selected = LANDING_ZONES.find((z) => z.id === GameState.selectedSiteId);
        GameState.orbit.cursorLatDeg = selected ? selected.latDeg : null;
        GameState.orbit.cursorLonDeg = selected ? selected.lonDeg : null;
    }


    canvas.addEventListener('pointerdown', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        if (GameState.phase === 'ORBIT_SELECT') {
            GameState.orbit.isDragging = true;
            GameState.orbit.dragStartX = e.clientX;
            GameState.orbit.dragMoved = false;
            GameState.orbit.slewTargetLon = null;
            GameState.orbit.dragVelocity = 0;
            canvas.setPointerCapture(e.pointerId);
            canvas.classList.add('is-dragging');
            syncOrbitCursorCoords(mx, my);
        } else if (GameState.phase === 'PROLOGUE') {
            // Immediate, responsive tap/click handling for iPad & desktop
            e.preventDefault();
            PrologueEngine.handleTap(mx, my);
        } else if (GameState.phase === 'HUNKER_DOWN') {
            // Keep astronaut active & moveable during 72-hour countdown
            e.preventDefault();
            HunkerDownEngine.handleTap(mx, my);
        } else if (GameState.phase === 'BASE_BUILDER') {
            e.preventDefault();
            try {
                canvas.setPointerCapture(e.pointerId);
            } catch {
                // Ignore if pointer capture is unavailable
            }
            builderGesture.activePointers.set(e.pointerId, { x: mx, y: my });
            if (builderGesture.activePointers.size === 1) {
                builderGesture.isPanning = false;
                builderGesture.didPinch = false;
                builderGesture.downX = mx;
                builderGesture.downY = my;
                builderGesture.lastX = mx;
                builderGesture.lastY = my;
                BaseBuilderEngine.handleHover(mx, my);
            } else if (builderGesture.activePointers.size === 2) {
                const pts = Array.from(builderGesture.activePointers.values());
                builderGesture.didPinch = true;
                builderGesture.isPanning = true;
                builderGesture.prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
                builderGesture.prevPinchMidX = (pts[0].x + pts[1].x) * 0.5;
                builderGesture.prevPinchMidY = (pts[0].y + pts[1].y) * 0.5;
                canvas.classList.add('is-dragging');
            }
        }
    });

    canvas.addEventListener('pointermove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        if (GameState.phase === 'ORBIT_SELECT') {
            if (GameState.orbit.isDragging) {
                const dx = e.clientX - GameState.orbit.dragStartX;
                if (Math.abs(dx) > 3) {
                    GameState.orbit.dragMoved = true;
                    if (GameState.orbit.autoRotate) {
                        GameState.orbit.autoRotate = false;
                        GameState.emit('ORBIT_SETTINGS_CHANGED');
                    }
                }
                const deltaLon = dx * 0.0055;
                GameState.orbit.rotationLon = OrbitRenderer.normalizeAngle(
                    GameState.orbit.rotationLon + deltaLon
                );
                GameState.orbit.dragVelocity = deltaLon * 12;
                GameState.orbit.dragStartX = e.clientX;
                syncOrbitCursorCoords(mx, my);
                return;
            }

            const hit = OrbitRenderer.findMarkerAt(mx, my);
            const nextHover = hit ? hit.zone.id : null;
            if (nextHover !== GameState.orbit.hoverSiteId) {
                GameState.orbit.hoverSiteId = nextHover;
                if (nextHover) AudioFX.playHover();
            }

            syncOrbitCursorCoords(mx, my, hit);
        } else if (GameState.phase === 'PROLOGUE') {

            PrologueEngine.handleHover(mx, my);
        } else if (GameState.phase === 'HUNKER_DOWN') {
            HunkerDownEngine.handleHover(mx, my);
        } else if (GameState.phase === 'BASE_BUILDER') {
            if (builderGesture.activePointers.has(e.pointerId)) {
                builderGesture.activePointers.set(e.pointerId, { x: mx, y: my });
                if (builderGesture.activePointers.size >= 2) {
                    const pts = Array.from(builderGesture.activePointers.values());
                    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
                    const midX = (pts[0].x + pts[1].x) * 0.5;
                    const midY = (pts[0].y + pts[1].y) * 0.5;
                    if (builderGesture.prevPinchDist > 6 && dist > 6) {
                        BaseBuilderEngine.panBy(
                            midX - builderGesture.prevPinchMidX,
                            midY - builderGesture.prevPinchMidY
                        );
                        BaseBuilderEngine.zoomAt(dist / builderGesture.prevPinchDist, midX, midY, true);
                    }
                    builderGesture.prevPinchDist = dist;
                    builderGesture.prevPinchMidX = midX;
                    builderGesture.prevPinchMidY = midY;
                    return;
                }
                if (builderGesture.activePointers.size === 1 && !builderGesture.didPinch) {
                    const totalMoved = Math.hypot(
                        mx - builderGesture.downX,
                        my - builderGesture.downY
                    );
                    if (!builderGesture.isPanning && totalMoved > 7) {
                        builderGesture.isPanning = true;
                        canvas.classList.add('is-dragging');
                    }
                    if (builderGesture.isPanning) {
                        BaseBuilderEngine.panBy(mx - builderGesture.lastX, my - builderGesture.lastY);
                    }
                    builderGesture.lastX = mx;
                    builderGesture.lastY = my;
                }
            }
            if (!builderGesture.isPanning) {
                BaseBuilderEngine.handleHover(mx, my);
            }
        }
    });

    canvas.addEventListener('pointerup', (e) => {
        if (GameState.phase === 'ORBIT_SELECT') {
            if (!GameState.orbit.isDragging) return;
            GameState.orbit.isDragging = false;
            canvas.classList.remove('is-dragging');

            if (!GameState.orbit.dragMoved) {
                const rect = canvas.getBoundingClientRect();
                const mx = e.clientX - rect.left;
                const my = e.clientY - rect.top;
                const hit = OrbitRenderer.findMarkerAt(mx, my);
                if (hit) {
                    GameState.selectSite(hit.zone.id, { slew: true });
                }
            }
            return;
        }

        if (GameState.phase === 'BASE_BUILDER' && builderGesture.activePointers.has(e.pointerId)) {
            const wasPanning = builderGesture.isPanning;
            const wasPinch = builderGesture.didPinch;
            builderGesture.activePointers.delete(e.pointerId);
            try {
                canvas.releasePointerCapture(e.pointerId);
            } catch {
                // Ignore
            }

            if (builderGesture.activePointers.size === 0) {
                canvas.classList.remove('is-dragging');
                builderGesture.isPanning = false;
                builderGesture.didPinch = false;
                builderGesture.prevPinchDist = 0;
                if (!wasPanning && !wasPinch) {
                    const rect = canvas.getBoundingClientRect();
                    const mx = e.clientX - rect.left;
                    const my = e.clientY - rect.top;
                    BaseBuilderEngine.handleHover(mx, my);
                    BaseBuilderEngine.handleTap(mx, my);
                }
            } else if (builderGesture.activePointers.size === 1) {
                const remaining = Array.from(builderGesture.activePointers.values())[0];
                builderGesture.lastX = remaining.x;
                builderGesture.lastY = remaining.y;
                builderGesture.prevPinchDist = 0;
            }
        }
    });

    canvas.addEventListener('pointercancel', (e) => {
        GameState.orbit.isDragging = false;
        if (builderGesture.activePointers.has(e.pointerId)) {
            builderGesture.activePointers.delete(e.pointerId);
        }
        if (builderGesture.activePointers.size === 0) {
            resetBuilderGestures();
        }
        canvas.classList.remove('is-dragging');
    });

    canvas.addEventListener(
        'wheel',
        (e) => {
            if (GameState.phase !== 'BASE_BUILDER') return;
            e.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
            BaseBuilderEngine.zoomAt(factor, mx, my, false);
        },
        { passive: false }
    );

    function update(dt) {
        if (GameState.orbit.transitionFlash > 0) {
            GameState.orbit.transitionFlash = Math.max(
                0,
                GameState.orbit.transitionFlash - dt * 2.4
            );
        }

        if (GameState.phase === 'ORBIT_SELECT') {
            OrbitRenderer.update(dt);
        } else if (GameState.phase === 'PROLOGUE') {
            PrologueEngine.update(dt);
        } else if (GameState.phase === 'HUNKER_DOWN') {
            HunkerDownEngine.update(dt);
        } else if (GameState.phase === 'BASE_BUILDER') {
            BaseBuilderEngine.update(dt);
        } else if (
            GameState.phase === 'MANIFEST' &&
            GameState.manifest.returnPhase === 'BASE_BUILDER'
        ) {
            // Keep colony ambient cycle & open resupply window timer ticking while chartering
            BaseBuilderEngine.update(dt * 0.5);
        }
    }

    function render(timeSec) {
        if (width <= 1 || height <= 1 || canvas.width <= 1 || canvas.height <= 1) {
            resize();
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        if (GameState.phase === 'ORBIT_SELECT') {
            OrbitRenderer.render(ctx, width, height, timeSec, dpr);
        } else if (GameState.phase === 'PROLOGUE') {
            PrologueEngine.render(ctx, width, height, dpr, timeSec);
        } else if (GameState.phase === 'MANIFEST') {
            if (GameState.manifest.returnPhase === 'BASE_BUILDER' && GameState.builder.initialized) {
                BaseBuilderEngine.render(ctx, width, height, dpr, timeSec);
            } else {
                PrologueEngine.render(ctx, width, height, dpr, timeSec);
            }
        } else if (GameState.phase === 'HUNKER_DOWN') {
            HunkerDownEngine.render(ctx, width, height, dpr, timeSec);
        } else if (GameState.phase === 'BASE_BUILDER') {
            BaseBuilderEngine.render(ctx, width, height, dpr, timeSec);
        }

        if (GameState.orbit.transitionFlash > 0) {
            ctx.fillStyle = `rgba(34, 211, 238, ${GameState.orbit.transitionFlash * 0.16})`;
            ctx.fillRect(0, 0, width, height);
        }
    }

    GameState.subscribe((eventType) => {
        if (eventType === 'PHASE_CHANGED') {
            resetBuilderGestures();
            canvas.classList.toggle(
                'is-eva',
                GameState.phase === 'PROLOGUE' ||
                GameState.phase === 'HUNKER_DOWN' ||
                GameState.phase === 'BASE_BUILDER'
            );
            canvas.classList.remove('is-dragging', 'is-targeting');
            scheduleResizeAndRedraw();
        }
    });

    if (typeof ResizeObserver !== 'undefined' && stage) {
        const stageObserver = new ResizeObserver(() => {
            scheduleResizeAndRedraw();
        });
        stageObserver.observe(stage);
    }

    window.addEventListener('resize', scheduleResizeAndRedraw);
    window.addEventListener('orientationchange', () => {
        scheduleResizeAndRedraw();
        setTimeout(scheduleResizeAndRedraw, 140);
    });
    window.addEventListener('pageshow', scheduleResizeAndRedraw);
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleResizeAndRedraw);
    }

    resize();
    scheduleResizeAndRedraw();
    requestAnimationFrame(() => {
        requestAnimationFrame(scheduleResizeAndRedraw);
    });

    return { update, render, resize, scheduleResizeAndRedraw };
})();
