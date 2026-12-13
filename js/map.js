// =========================================================
// PARIKRAMAPATH - VIEWPORT VIRTUALIZATION, PAGDANDI/SATELLITE LAYERS & GPS-FIRST ORIGIN
// =========================================================

window.map = null;
window.padavLayer = L.layerGroup();
window.routeLayer = L.layerGroup();
window.autoPadavLinkLayer = L.layerGroup();
window.adminLiveYatrisLayer = L.layerGroup();
window.activeYatraPadavs = [];
window.filteredPadavsPool = [];
window.activeCustomRoutes = [];
window.padavMarkersMap = {};
window.adminYatriMarkersMap = {};
window.osrmGeometryCache = {};
window.osrmDistanceCache = {};
window.routeMatchCache = {};
window.preparedCustomPolylinesCache = null;
window.focusedOriginPadavId = null;
window._viewportRenderTimer = null;

// Live Yatri GPS Tracking, 500m Auto-Hide & Branch Selection
window.yatriLiveCoords = null;
window.yatriLiveMarker = null;
window.passedPadavIds = new Set();
window.abandonedBranchIds = new Set();
window.activeLiveNavLeg = null;
window.isPickingEditLocation = false;
window.hasCenteredOnLiveGps = false;
window.lastDbLocationPingMs = 0;
window.lastLiveNavCalcMs = 0;
window.lastBatterySaverGpsPt = null;
window.adminYatriRealtimeSub = null;
window.adminVisitorRealtimeSub = null;
window.isExplicitlyChangingStartPoint = false;

function invalidateCustomRouteCaches() {
    window.preparedCustomPolylinesCache = null;
    window.routeMatchCache = {};
    window.osrmDistanceCache = {};
    window.osrmGeometryCache = {};
}

function getOrCreateGuestVisitorId() {
    try {
        let vid = localStorage.getItem('parikrama_guest_visitor_id');
        if (!vid) {
            vid = 'guest_' + Math.random().toString(36).substring(2, 10) + '_' + Date.now();
            localStorage.setItem('parikrama_guest_visitor_id', vid);
        }
        return vid;
    } catch (e) {
        return 'guest_temp_' + Date.now();
    }
}

// ---------------------------------------------------------
// PERMANENT STARTING POINT PERSISTENCE (100% LOCKED PER YATRA)
// ---------------------------------------------------------
function getSavedStartPadavKey(yatra) {
    const slug = (yatra?.slug || yatra?.id || 'default').toString().toLowerCase().trim();
    return `parikrama_start_padav_${slug}`;
}

function saveUserStartPadavLocal(yatra, padavObj) {
    if (!yatra || !padavObj) return;
    try {
        localStorage.setItem(getSavedStartPadavKey(yatra), JSON.stringify({
            id: padavObj.id,
            name: padavObj.name,
            lat: padavObj.lat,
            lng: padavObj.lng,
            locked: true
        }));
    } catch (e) {}
}

function getSavedUserStartPadavLocal(yatra) {
    if (!yatra) return null;
    try {
        const raw = localStorage.getItem(getSavedStartPadavKey(yatra));
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

window.openStartPointChanger = function() {
    window.isExplicitlyChangingStartPoint = true;
    const mainApp = document.getElementById('mainAppContainer');
    const spGate = document.getElementById('startPointGate');
    if (mainApp) mainApp.style.display = 'none';
    if (spGate) spGate.style.display = 'flex';
};

(function attachPermanentStartLockGuard() {
    if (typeof MutationObserver === 'undefined') return;
    document.addEventListener('DOMContentLoaded', () => {
        const spGate = document.getElementById('startPointGate');
        if (!spGate) return;

        const observer = new MutationObserver(() => {
            if (spGate.style.display !== 'none' && !window.isExplicitlyChangingStartPoint) {
                if (window.activeYatra) {
                    const savedStart = window.selectedStartPadav || getSavedUserStartPadavLocal(window.activeYatra);
                    if (savedStart && savedStart.id) {
                        window.selectedStartPadav = savedStart;
                        const badgeEl = document.getElementById('activeStartBadge');
                        if (badgeEl) badgeEl.innerText = savedStart.name;

                        spGate.style.display = 'none';
                        if (typeof launchYatraMap === 'function') {
                            launchYatraMap();
                        } else {
                            const mainApp = document.getElementById('mainAppContainer');
                            if (mainApp) mainApp.style.display = 'block';
                            initAndLoadIsolatedMap();
                        }
                    }
                }
            }
        });

        observer.observe(spGate, { attributes: true, attributeFilter: ['style'] });
    });
})();

window.setManualStartPadav = function(padavId) {
    if (!window.activeYatra) return;
    const found = (window.activeYatraPadavs || []).find(p => String(p.id) === String(padavId));
    if (!found) return;

    window.selectedStartPadav = found;
    // Starting point set hone ke baad focus/origin GPS ke hisab se aage chale, bar-bar start point na dikhe
    window.focusedOriginPadavId = null;
    window.passedPadavIds.add(found.id);
    window.abandonedBranchIds.delete(found.id);
    window.isExplicitlyChangingStartPoint = false;
    saveUserStartPadavLocal(window.activeYatra, found);

    if (window.ParikramaOffline && typeof window.ParikramaOffline.ensureTodayDiaryEntry === 'function') {
        window.ParikramaOffline.ensureTodayDiaryEntry(window.activeYatra, found.name);
    }

    const badgeEl = document.getElementById('activeStartBadge');
    if (badgeEl) badgeEl.innerText = found.name;

    renderIsolatedPadavs(window.activeYatraPadavs, true);
    alert(`🚩 "${found.name}" प्रारंभिक पड़ाव सेट हो गया है। अब आगे की दूरी आपकी GPS लोकेशन के अनुसार दिखेगी।`);
};

// ---------------------------------------------------------
// NEXT PADAV SEARCH FILTER INSIDE ADD/EDIT PADAV MODAL
// ---------------------------------------------------------
function injectNextPadavPickerSearch() {
    const picker = document.getElementById('nextPadavPicker');
    if (!picker) return;

    let searchBox = document.getElementById('nextPadavPickerSearchInput');
    if (!searchBox) {
        searchBox = document.createElement('input');
        searchBox.type = 'text';
        searchBox.id = 'nextPadavPickerSearchInput';
        searchBox.placeholder = '🔍 अगला पड़ाव नाम लिखकर खोजें...';
        searchBox.className = 'form-input';
        searchBox.style.cssText = 'margin-bottom:6px; font-size:12.5px; background:#ffffff; border:1px solid #8bc34a;';
        picker.parentNode.insertBefore(searchBox, picker);

        searchBox.addEventListener('input', function() {
            const q = this.value.toLowerCase().trim();
            const currentVal = picker.value;
            const opts = Array.from(picker.options);

            opts.forEach((opt, idx) => {
                if (idx === 0) {
                    opt.hidden = false;
                    return;
                }
                const match = !q || (opt.text || '').toLowerCase().includes(q);
                opt.hidden = !match;
                opt.style.display = match ? '' : 'none';
            });

            if (q) {
                const firstVisible = opts.find((o, i) => i > 0 && !o.hidden);
                if (firstVisible && (!currentVal || picker.options[picker.selectedIndex]?.hidden)) {
                    picker.value = firstVisible.value;
                }
            }
        });
    } else {
        searchBox.value = '';
        Array.from(picker.options).forEach(opt => {
            opt.hidden = false;
            opt.style.display = '';
        });
    }
}

(function attachNextPadavSearchObserver() {
    if (typeof MutationObserver === 'undefined') return;
    document.addEventListener('DOMContentLoaded', () => {
        injectNextPadavPickerSearch();
        const modalEl = document.getElementById('addPadavModal');
        if (modalEl) {
            const obs = new MutationObserver(() => {
                if (modalEl.style.display !== 'none') {
                    setTimeout(injectNextPadavPickerSearch, 0);
                }
            });
            obs.observe(modalEl, { attributes: true, attributeFilter: ['style'] });
        }
    });
})();

// ---------------------------------------------------------
// FUNCTION GROUP 1: MANUAL POINT-TO-POINT LINE DRAWING (WITH EDIT & DELETE)
// ---------------------------------------------------------
window.isManualDrawing = false;
window.manualDrawnPoints = [];
window.manualHistoryStack = [];
window.manualTempLine = null;
window.editingCustomRouteId = null;

// ---------------------------------------------------------
// FUNCTION GROUP 2: ALAG GPS FOLLOW RECORDER (BACKGROUND + SCREEN-OFF SAFE)
// ---------------------------------------------------------
window.isGpsFollowActive = false;
window.isGpsPaused = false;
window.gpsWatchId = null;
window.gpsBackupInterval = null;
window.gpsFollowWakeLock = null;
window.gpsRecordedPoints = [];
window.gpsTempLine = null;
window.lastValidGpsPt = null;
window.lastValidGpsTime = 0;

const GPS_FOLLOW_STORAGE_KEY = 'parikrama_gps_follow_backup_v1';

function saveGpsFollowStateLocal() {
    try {
        if (!window.isGpsFollowActive) {
            localStorage.removeItem(GPS_FOLLOW_STORAGE_KEY);
            return;
        }
        localStorage.setItem(GPS_FOLLOW_STORAGE_KEY, JSON.stringify({
            active: true,
            paused: !!window.isGpsPaused,
            yatraId: window.activeYatra?.id || null,
            points: window.gpsRecordedPoints || [],
            lastPt: window.lastValidGpsPt || null,
            lastTime: window.lastValidGpsTime || Date.now()
        }));
    } catch (e) {}
}

function loadGpsFollowStateLocal() {
    try {
        const raw = localStorage.getItem(GPS_FOLLOW_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

async function requestGpsFollowWakeLock() {
    try {
        if ('wakeLock' in navigator && document.visibilityState === 'visible') {
            if (!window.gpsFollowWakeLock || window.gpsFollowWakeLock.released) {
                window.gpsFollowWakeLock = await navigator.wakeLock.request('screen');
            }
        }
    } catch (e) {}
}

function releaseGpsFollowWakeLock() {
    try {
        if (window.gpsFollowWakeLock && !window.gpsFollowWakeLock.released) {
            window.gpsFollowWakeLock.release();
        }
    } catch (e) {}
    window.gpsFollowWakeLock = null;
}

function safeT(key, fallback) {
    try {
        if (typeof t === 'function') return t(key) || fallback;
    } catch (e) {}
    return fallback;
}

function getDistanceInMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getOfflineEstimatedPathKm(lat1, lng1, lat2, lng2) {
    const meters = getDistanceInMeters(lat1, lng1, lat2, lng2);
    if (isNaN(meters) || meters <= 0) return null;
    const km = (meters / 1000) * 1.25;
    return Math.max(0.1, parseFloat(km.toFixed(1)));
}

function isUserAdminOrMod() {
    if (!window.currentProfile || !window.currentProfile.role) return false;
    const r = window.currentProfile.role.toLowerCase().trim().replace(/\s+/g, '_');
    return (r === 'super_admin' || r === 'admin' || r === 'moderator');
}

function isStrictSuperOrAdmin() {
    if (!window.currentProfile || !window.currentProfile.role) return false;
    const r = window.currentProfile.role.toLowerCase().trim().replace(/\s+/g, '_');
    return (r === 'super_admin' || r === 'admin');
}

function getPathTypeStyleInfo(pathLabel, fallbackColor = '#2e7d32') {
    const raw = (pathLabel || '').toString().trim();
    const low = raw.toLowerCase();

    if (low.includes('पगडंडी') || low.includes('pagdandi') || low.includes('जंगल') || low.includes('पहाड़ी') || low.includes('कच्चा')) {
        return {
            color: '#2e7d32',
            dashArray: '6, 8',
            label: raw || '🥾 पगडंडी / कच्चा मार्ग'
        };
    }
    if (low.includes('नदी') || low.includes('तट') || low.includes('river') || low.includes('ghat')) {
        return {
            color: '#0277bd',
            dashArray: '8, 6',
            label: raw || '🌊 नदी किनारा / तट मार्ग'
        };
    }
    if (low.includes('पक्का') || low.includes('रोड') || low.includes('road') || low.includes('highway')) {
        return {
            color: '#d84315',
            dashArray: '10, 6',
            label: raw || '🛣️ पक्का रोड मार्ग'
        };
    }
    return {
        color: fallbackColor,
        dashArray: '8, 8',
        label: raw || '🥾 पगडंडी / परिक्रमा मार्ग'
    };
}

// =========================================================
// RENDER ALL CUSTOM ROUTES ON MAP (WITH EDIT / DELETE POPUP FOR ADMIN)
// =========================================================
function renderCustomRoutesOnMap() {
    if (!window.routeLayer) return;
    window.routeLayer.clearLayers();

    const canEditRoute = isUserAdminOrMod();

    (window.activeCustomRoutes || []).forEach((r, idx) => {
        if (!Array.isArray(r.coordinates) || r.coordinates.length < 2) return;
        const routeKey = r.id !== undefined && r.id !== null ? String(r.id) : `idx_${idx}`;

        const adminControlsHtml = canEditRoute
            ? `
                <div style="display:flex; gap:5px; margin-top:7px; border-top:1px dashed #ccc; padding-top:6px;">
                    <button type="button" onclick="editCustomRouteLine('${routeKey}')" style="flex:1; background:#ffc107; color:#000; border:none; padding:5px 7px; border-radius:4px; font-size:11.5px; font-weight:bold; cursor:pointer;">✏️ Edit</button>
                    <button type="button" onclick="deleteCustomRouteLine('${routeKey}')" style="flex:1; background:#dc3545; color:#fff; border:none; padding:5px 7px; border-radius:4px; font-size:11.5px; font-weight:bold; cursor:pointer;">🗑️ Delete</button>
                </div>
              `
            : '';

        const popupHtml = `
            <div style="min-width:165px; font-family:sans-serif;">
                <b>🛣️ ${r.route_name || 'कस्टम मार्ग'}</b><br>
                <small style="color:#555;">${r.sub_route || ''}</small>
                ${adminControlsHtml}
            </div>
        `;

        L.polyline(r.coordinates, {
            color: r.color || window.activeYatra?.theme_color || '#d84315',
            weight: 4,
            opacity: 0.68,
            smoothFactor: 1.5
        }).bindPopup(popupHtml).addTo(window.routeLayer);
    });
}

window.editCustomRouteLine = function(routeKey) {
    if (!isUserAdminOrMod()) return;

    const routeIdx = (window.activeCustomRoutes || []).findIndex((r, i) => {
        const k = r.id !== undefined && r.id !== null ? String(r.id) : `idx_${i}`;
        return k === String(routeKey);
    });
    if (routeIdx === -1) return;

    const targetRoute = window.activeCustomRoutes[routeIdx];
    if (!Array.isArray(targetRoute.coordinates) || targetRoute.coordinates.length === 0) return;

    if (window.map) window.map.closePopup();
    if (window.isGpsFollowActive) cancelGpsFollowRecording();

    window.editingCustomRouteId = targetRoute.id !== undefined && targetRoute.id !== null ? targetRoute.id : `idx_${routeIdx}`;
    window.isManualDrawing = true;
    window.manualDrawnPoints = targetRoute.coordinates.map(pt =>
        Array.isArray(pt) ? [parseFloat(pt[0]), parseFloat(pt[1])] : [parseFloat(pt.lat), parseFloat(pt.lng)]
    );
    window.manualHistoryStack = window.manualDrawnPoints.map(() => 1);

    const hud = document.getElementById('liveYatraNavHud');
    if (hud) hud.style.display = 'none';

    const toolbar = document.getElementById('manualDrawToolbar');
    if (toolbar) {
        toolbar.style.display = 'block';
        toolbar.style.cursor = 'move';
        makeElementMovable(toolbar);
    }

    updateManualTempLine();
    const statusEl = document.getElementById('manualDrawStatus');
    if (statusEl) {
        statusEl.innerHTML = `<span style="color:#1565c0; font-weight:bold;">✏️ "${targetRoute.route_name}" संपादन मोड: Undo से बिंदु हटाएं या मैप पर क्लिक कर आगे बढ़ाएं।</span>`;
    }
};

window.deleteCustomRouteLine = async function(routeKey) {
    if (!isUserAdminOrMod()) return;

    const routeIdx = (window.activeCustomRoutes || []).findIndex((r, i) => {
        const k = r.id !== undefined && r.id !== null ? String(r.id) : `idx_${i}`;
        return k === String(routeKey);
    });
    if (routeIdx === -1) return;

    const targetRoute = window.activeCustomRoutes[routeIdx];
    if (!confirm(`⚠️ क्या आप वाकई "${targetRoute.route_name || 'इस मार्ग'}" लाइन को डिलीट करना चाहते हैं?`)) return;

    if (window.map) window.map.closePopup();

    if (targetRoute.id !== undefined && targetRoute.id !== null) {
        const { error } = await supabaseClient.from('yatra_routes').delete().eq('id', targetRoute.id);
        if (error) return alert("Route delete error: " + error.message);
    }

    window.activeCustomRoutes.splice(routeIdx, 1);
    invalidateCustomRouteCaches();

    if (window.ParikramaOffline) {
        setTimeout(() => {
            window.ParikramaOffline.saveYatraOfflinePack(window.activeYatra, window.activeYatraPadavs, window.activeCustomRoutes);
        }, 500);
    }

    renderCustomRoutesOnMap();
    applyMapFilters();
    alert("🗑️ मार्ग लाइन हटा दी गई है।");
};

// =========================================================
// SEARCH LOCATION FOR QUICK ADD PADAV ON MAP
// =========================================================
function buildQuickAddPadavPopupHtml(latStr, lngStr, placeLabel = '') {
    const adminLabel = isUserAdminOrMod()
        ? '➕ यहाँ नया पड़ाव जोड़ें (सीधे लाइव)'
        : '➕ नया पड़ाव सुझाएं (Admin अप्रूवल के बाद दिखेगा)';
    const titleText = placeLabel ? `📍 ${placeLabel}` : '📍 चयनित स्थान';

    return `
        <div style="text-align:center; font-family:sans-serif; min-width:205px;">
            <div style="display:flex; gap:4px; margin-bottom:7px;">
                <input type="text" id="quickPadavLocationSearchInput" placeholder="स्थान खोजें (गाँव/मंदिर)..."
                    onkeydown="if(event.key==='Enter'){ event.preventDefault(); searchQuickAddPadavLocation(); }"
                    style="flex:1; padding:5px 7px; border:1px solid #ccc; border-radius:4px; font-size:12px; outline:none;" />
                <button type="button" onclick="searchQuickAddPadavLocation()"
                    style="background:#1565c0; color:#fff; border:none; padding:5px 9px; border-radius:4px; font-size:12px; cursor:pointer; font-weight:bold;">
                    🔍
                </button>
            </div>
            <div id="quickPadavSearchStatus" style="font-size:11px; color:#d84315; margin-bottom:4px; display:none;"></div>
            <b style="font-size:12px; color:#333;">${titleText}</b><br>
            <small style="color:#666;">${latStr}, ${lngStr}</small><br>
            <button onclick="openAddPadavAtCoords('${latStr}', '${lngStr}')" 
                style="margin-top:8px; width:100%; background:#2e7d32; color:white; border:none; padding:7px 10px; border-radius:5px; font-size:12px; font-weight:bold; cursor:pointer;">
                ${adminLabel}
            </button>
        </div>
    `;
}

window.searchQuickAddPadavLocation = async function() {
    const inputEl = document.getElementById('quickPadavLocationSearchInput');
    const statusEl = document.getElementById('quickPadavSearchStatus');
    if (!inputEl || !window.map) return;

    const query = inputEl.value.trim();
    if (!query) return;

    if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.style.color = '#0288d1';
        statusEl.innerText = '⏳ स्थान खोजा जा रहा है...';
    }

    const localMatch = (window.activeYatraPadavs || []).find(p =>
        p.name && p.name.toLowerCase().includes(query.toLowerCase()) && p.lat && p.lng
    );

    if (localMatch) {
        const lat = parseFloat(localMatch.lat);
        const lng = parseFloat(localMatch.lng);
        const latStr = lat.toFixed(6);
        const lngStr = lng.toFixed(6);
        window.map.flyTo([lat, lng], 14);
        L.popup()
            .setLatLng([lat, lng])
            .setContent(buildQuickAddPadavPopupHtml(latStr, lngStr, localMatch.name))
            .openOn(window.map);
        return;
    }

    try {
        const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
        const res = await fetch(url, { headers: { 'Accept-Language': 'hi,en' } });
        const results = await res.json();

        if (Array.isArray(results) && results.length > 0) {
            const hit = results[0];
            const lat = parseFloat(hit.lat);
            const lng = parseFloat(hit.lon);
            const latStr = lat.toFixed(6);
            const lngStr = lng.toFixed(6);
            const shortName = (hit.display_name || query).split(',')[0];

            window.map.flyTo([lat, lng], 14);
            L.popup()
                .setLatLng([lat, lng])
                .setContent(buildQuickAddPadavPopupHtml(latStr, lngStr, shortName))
                .openOn(window.map);
            return;
        }

        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.style.color = '#dc3545';
            statusEl.innerText = '❌ स्थान नहीं मिला, दूसरा नाम लिखें।';
        }
    } catch (e) {
        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.style.color = '#dc3545';
            statusEl.innerText = '❌ सर्च में त्रुटि हुई।';
        }
    }
};

// =========================================================
// FAST BOUNDING-BOX & CACHED BIDIRECTIONAL CUSTOM ROUTE + HYBRID ROAD CONNECTOR
// =========================================================
function getAllCustomRoutePolylines() {
    const routes = window.activeCustomRoutes || [];
    if (window.preparedCustomPolylinesCache && window.preparedCustomPolylinesCache._sourceRef === routes && window.preparedCustomPolylinesCache._len === routes.length) {
        return window.preparedCustomPolylinesCache.items;
    }

    const list = [];
    for (const r of routes) {
        if (!Array.isArray(r.coordinates) || r.coordinates.length < 2) continue;
        const pts = [];
        let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;

        for (let i = 0; i < r.coordinates.length; i++) {
            const pt = r.coordinates[i];
            const lat = Array.isArray(pt) ? parseFloat(pt[0]) : parseFloat(pt.lat);
            const lng = Array.isArray(pt) ? parseFloat(pt[1]) : parseFloat(pt.lng);
            if (isNaN(lat) || isNaN(lng)) continue;
            pts.push([lat, lng]);
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }

        if (pts.length >= 2) {
            const cumMeters = new Float64Array(pts.length);
            for (let i = 1; i < pts.length; i++) {
                cumMeters[i] = cumMeters[i - 1] + getDistanceInMeters(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
            }

            list.push({
                route: r,
                coords: pts,
                cumMeters,
                bbox: { minLat, maxLat, minLng, maxLng }
            });
        }
    }

    window.preparedCustomPolylinesCache = {
        _sourceRef: routes,
        _len: routes.length,
        items: list
    };
    return list;
}

function isPointInsideBbox(lat, lng, bbox, padDeg = 0.025) {
    return lat >= (bbox.minLat - padDeg) &&
           lat <= (bbox.maxLat + padDeg) &&
           lng >= (bbox.minLng - padDeg) &&
           lng <= (bbox.maxLng + padDeg);
}

function getNearestPointOnPolyline(lat, lng, polyItem) {
    const coords = polyItem.coords;
    if (!isPointInsideBbox(lat, lng, polyItem.bbox, 0.025)) {
        return { index: -1, distMeters: Infinity };
    }

    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
        const d = getDistanceInMeters(lat, lng, coords[i][0], coords[i][1]);
        if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
        }
    }
    return { index: bestIdx, distMeters: bestDist };
}

function measurePolylineSegmentMeters(polyItem, idxA, idxB) {
    if (polyItem.cumMeters) {
        return Math.abs(polyItem.cumMeters[idxB] - polyItem.cumMeters[idxA]);
    }
    const coords = polyItem.coords;
    const from = Math.min(idxA, idxB);
    const to = Math.max(idxA, idxB);
    let total = 0;
    for (let i = from; i < to; i++) {
        total += getDistanceInMeters(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
    }
    return total;
}

function slicePolylineCoords(coords, idxA, idxB) {
    if (idxA <= idxB) {
        return coords.slice(idxA, idxB + 1);
    }
    const sub = coords.slice(idxB, idxA + 1);
    sub.reverse();
    return sub;
}

function findCustomRouteMatch(lat1, lng1, lat2, lng2) {
    if (isNaN(lat1) || isNaN(lng1) || isNaN(lat2) || isNaN(lng2)) return null;

    const cacheKey = `${lat1.toFixed(5)}_${lng1.toFixed(5)}_${lat2.toFixed(5)}_${lng2.toFixed(5)}`;
    if (Object.prototype.hasOwnProperty.call(window.routeMatchCache, cacheKey)) {
        return window.routeMatchCache[cacheKey];
    }

    const polylines = getAllCustomRoutePolylines();
    if (polylines.length === 0) {
        window.routeMatchCache[cacheKey] = null;
        return null;
    }

    const snapToleranceMeters = 1500;
    let bestFullMeters = Infinity;
    let bestFullCoords = null;
    let bestFullName = '';

    for (const polyItem of polylines) {
        const nearStart = getNearestPointOnPolyline(lat1, lng1, polyItem);
        if (nearStart.distMeters > snapToleranceMeters) continue;

        const nearEnd = getNearestPointOnPolyline(lat2, lng2, polyItem);
        if (nearEnd.distMeters <= snapToleranceMeters) {
            const segMeters = measurePolylineSegmentMeters(polyItem, nearStart.index, nearEnd.index);
            const totalMeters = segMeters + (nearStart.distMeters > 40 ? nearStart.distMeters : 0) + (nearEnd.distMeters > 40 ? nearEnd.distMeters : 0);
            if (totalMeters > 10 && totalMeters < bestFullMeters) {
                bestFullMeters = totalMeters;
                bestFullName = polyItem.route?.route_name || 'कस्टम मार्ग';
                bestFullCoords = [
                    [lat1, lng1],
                    ...slicePolylineCoords(polyItem.coords, nearStart.index, nearEnd.index),
                    [lat2, lng2]
                ];
            }
        }
    }

    if (bestFullMeters < Infinity) {
        const res = {
            mode: 'full',
            routeName: bestFullName,
            customKm: parseFloat((bestFullMeters / 1000).toFixed(1)),
            customCoords: bestFullCoords
        };
        window.routeMatchCache[cacheKey] = res;
        return res;
    }

    for (let i = 0; i < polylines.length; i++) {
        const polyA = polylines[i];
        const startOnA = getNearestPointOnPolyline(lat1, lng1, polyA);
        if (startOnA.distMeters > snapToleranceMeters) continue;

        for (let j = 0; j < polylines.length; j++) {
            if (i === j) continue;
            const polyB = polylines[j];
            if (polyA.bbox.maxLat + 0.015 < polyB.bbox.minLat || polyA.bbox.minLat - 0.015 > polyB.bbox.maxLat ||
                polyA.bbox.maxLng + 0.015 < polyB.bbox.minLng || polyA.bbox.minLng - 0.015 > polyB.bbox.maxLng) {
                continue;
            }

            const endOnB = getNearestPointOnPolyline(lat2, lng2, polyB);
            if (endOnB.distMeters > snapToleranceMeters) continue;

            const rA = polyA.coords;
            const rB = polyB.coords;
            const stepA = Math.max(1, Math.floor(rA.length / 80));
            const stepB = Math.max(1, Math.floor(rB.length / 80));

            let bestJunctionDist = 750;
            let jIdxA = -1;
            let jIdxB = -1;
            for (let a = 0; a < rA.length; a += stepA) {
                for (let b = 0; b < rB.length; b += stepB) {
                    const d = getDistanceInMeters(rA[a][0], rA[a][1], rB[b][0], rB[b][1]);
                    if (d < bestJunctionDist) {
                        bestJunctionDist = d;
                        jIdxA = a;
                        jIdxB = b;
                    }
                }
            }

            if (jIdxA !== -1 && jIdxB !== -1) {
                const distA = measurePolylineSegmentMeters(polyA, startOnA.index, jIdxA);
                const distB = measurePolylineSegmentMeters(polyB, jIdxB, endOnB.index);
                const combined = distA + distB + bestJunctionDist + (startOnA.distMeters > 40 ? startOnA.distMeters : 0) + (endOnB.distMeters > 40 ? endOnB.distMeters : 0);
                if (combined > 10 && combined < bestFullMeters) {
                    bestFullMeters = combined;
                    bestFullName = polyA.route?.route_name || polyB.route?.route_name || 'कस्टम मार्ग';
                    bestFullCoords = [
                        [lat1, lng1],
                        ...slicePolylineCoords(rA, startOnA.index, jIdxA),
                        ...slicePolylineCoords(rB, jIdxB, endOnB.index),
                        [lat2, lng2]
                    ];
                }
            }
        }
    }

    if (bestFullMeters < Infinity) {
        const res = {
            mode: 'full',
            routeName: bestFullName,
            customKm: parseFloat((bestFullMeters / 1000).toFixed(1)),
            customCoords: bestFullCoords
        };
        window.routeMatchCache[cacheKey] = res;
        return res;
    }

    let bestPartial = null;
    let bestHeuristicMeters = Infinity;
    const directSpanMeters = getDistanceInMeters(lat1, lng1, lat2, lng2);

    for (const polyItem of polylines) {
        const coords = polyItem.coords;
        const nearStart = getNearestPointOnPolyline(lat1, lng1, polyItem);
        const nearEnd = getNearestPointOnPolyline(lat2, lng2, polyItem);

        if (nearStart.distMeters <= snapToleranceMeters && nearEnd.distMeters > snapToleranceMeters) {
            const firstPt = coords[0];
            const lastPt = coords[coords.length - 1];
            const distFirstToTarget = getDistanceInMeters(firstPt[0], firstPt[1], lat2, lng2);
            const distLastToTarget = getDistanceInMeters(lastPt[0], lastPt[1], lat2, lng2);

            const exitIdx = distLastToTarget <= distFirstToTarget ? (coords.length - 1) : 0;
            const exitPt = coords[exitIdx];
            const remToTarget = Math.min(distFirstToTarget, distLastToTarget);
            const customSegMeters = measurePolylineSegmentMeters(polyItem, nearStart.index, exitIdx) + (nearStart.distMeters > 40 ? nearStart.distMeters : 0);

            if (customSegMeters > 20 && remToTarget < (directSpanMeters * 1.85)) {
                const heuristic = customSegMeters + remToTarget;
                if (heuristic < bestHeuristicMeters) {
                    bestHeuristicMeters = heuristic;
                    bestPartial = {
                        mode: 'partial_from_start',
                        routeName: polyItem.route?.route_name || 'कस्टम मार्ग',
                        customKm: parseFloat((customSegMeters / 1000).toFixed(1)),
                        customCoords: [[lat1, lng1], ...slicePolylineCoords(coords, nearStart.index, exitIdx)],
                        roadFrom: exitPt,
                        roadTo: [lat2, lng2]
                    };
                }
            }
        }

        if (nearEnd.distMeters <= snapToleranceMeters && nearStart.distMeters > snapToleranceMeters) {
            const firstPt = coords[0];
            const lastPt = coords[coords.length - 1];
            const distStartToFirst = getDistanceInMeters(lat1, lng1, firstPt[0], firstPt[1]);
            const distStartToLast = getDistanceInMeters(lat1, lng1, lastPt[0], lastPt[1]);

            const entryIdx = distStartToFirst <= distStartToLast ? 0 : (coords.length - 1);
            const entryPt = coords[entryIdx];
            const approachFromStart = Math.min(distStartToFirst, distStartToLast);
            const customSegMeters = measurePolylineSegmentMeters(polyItem, entryIdx, nearEnd.index) + (nearEnd.distMeters > 40 ? nearEnd.distMeters : 0);

            if (customSegMeters > 20 && approachFromStart < (directSpanMeters * 1.85)) {
                const heuristic = approachFromStart + customSegMeters;
                if (heuristic < bestHeuristicMeters) {
                    bestHeuristicMeters = heuristic;
                    bestPartial = {
                        mode: 'partial_to_end',
                        routeName: polyItem.route?.route_name || 'कस्टम मार्ग',
                        customKm: parseFloat((customSegMeters / 1000).toFixed(1)),
                        customCoords: [...slicePolylineCoords(coords, entryIdx, nearEnd.index), [lat2, lng2]],
                        roadFrom: [lat1, lng1],
                        roadTo: entryPt
                    };
                }
            }
        }
    }

    window.routeMatchCache[cacheKey] = bestPartial;
    return bestPartial;
}

function hasCustomDrawnRouteBetween(lat1, lng1, lat2, lng2) {
    const match = findCustomRouteMatch(lat1, lng1, lat2, lng2);
    return match !== null && match.mode === 'full' && match.customKm > 0;
}

function getCustomRouteKmBetween(lat1, lng1, lat2, lng2) {
    const match = findCustomRouteMatch(lat1, lng1, lat2, lng2);
    if (!match) return null;
    if (match.mode === 'full') return match.customKm;

    const roadKey = `seg_${match.roadFrom[0].toFixed(5)}_${match.roadFrom[1].toFixed(5)}_${match.roadTo[0].toFixed(5)}_${match.roadTo[1].toFixed(5)}`;
    if (window.osrmDistanceCache[roadKey]) {
        return parseFloat((match.customKm + window.osrmDistanceCache[roadKey]).toFixed(1));
    }

    const estRoadKm = (getDistanceInMeters(match.roadFrom[0], match.roadFrom[1], match.roadTo[0], match.roadTo[1]) / 1000) * 1.25;
    return parseFloat((match.customKm + estRoadKm).toFixed(1));
}

function getRemainingCustomRouteKmFromLiveGps(uLat, uLng, targetPadav) {
    if (!targetPadav || !targetPadav.lat || !targetPadav.lng) return null;
    const lat2 = parseFloat(targetPadav.lat);
    const lng2 = parseFloat(targetPadav.lng);
    const customOrHybrid = getCustomRouteKmBetween(uLat, uLng, lat2, lng2);
    if (customOrHybrid !== null && customOrHybrid > 0) return customOrHybrid;

    const liveCacheKey = `live_${targetPadav.id}`;
    if (window.osrmDistanceCache[liveCacheKey]) {
        return window.osrmDistanceCache[liveCacheKey];
    }

    return getOfflineEstimatedPathKm(uLat, uLng, lat2, lng2);
}

function getResolvedPathKmSync(fromPadav, toPadav, savedKm, routeIdx = 0) {
    if (!fromPadav || !toPadav) return savedKm || null;

    const lat1 = parseFloat(fromPadav.lat);
    const lng1 = parseFloat(fromPadav.lng);
    const lat2 = parseFloat(toPadav.lat);
    const lng2 = parseFloat(toPadav.lng);

    const cacheKey = `${fromPadav.id}_${toPadav.id}_${routeIdx}`;
    const directRoadKm = window.osrmDistanceCache[cacheKey] || null;
    const customKm = getCustomRouteKmBetween(lat1, lng1, lat2, lng2);

    if (directRoadKm !== null && customKm !== null) {
        return Math.min(directRoadKm, customKm);
    }
    if (directRoadKm !== null) return directRoadKm;
    if (customKm !== null) return customKm;

    if (savedKm && parseFloat(savedKm) > 0) {
        return parseFloat(savedKm);
    }

    return getOfflineEstimatedPathKm(lat1, lng1, lat2, lng2);
}

async function fetchOsrmSegmentDistanceAndGeom(ptA, ptB) {
    const segKey = `seg_${ptA[0].toFixed(5)}_${ptA[1].toFixed(5)}_${ptB[0].toFixed(5)}_${ptB[1].toFixed(5)}`;
    if (window.osrmDistanceCache[segKey] && window.osrmGeometryCache[segKey]) {
        return {
            km: window.osrmDistanceCache[segKey],
            latLngs: window.osrmGeometryCache[segKey]
        };
    }

    if (!navigator.onLine) return null;

    try {
        const url = `https://router.project-osrm.org/route/v1/foot/${ptA[1]},${ptA[0]};${ptB[1]},${ptB[0]}?overview=full&geometries=geojson`;
        const res = await fetch(url);
        const data = await res.json();
        if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
            const km = parseFloat((data.routes[0].distance / 1000).toFixed(1));
            const latLngs = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
            window.osrmDistanceCache[segKey] = km;
            window.osrmGeometryCache[segKey] = latLngs;
            return { km, latLngs };
        }
    } catch (e) {}

    return null;
}

async function fetchRealRoadKmAsync(fromPadav, toPadav, routeIdx = 0) {
    if (!fromPadav || !toPadav) return null;

    const spanEl = document.getElementById(`km_badge_${fromPadav.id}_${toPadav.id}_${routeIdx}`);
    const lat1 = parseFloat(fromPadav.lat);
    const lng1 = parseFloat(fromPadav.lng);
    const lat2 = parseFloat(toPadav.lat);
    const lng2 = parseFloat(toPadav.lng);

    const cacheKey = `${fromPadav.id}_${toPadav.id}_${routeIdx}`;
    let directRoadKm = window.osrmDistanceCache[cacheKey] || null;

    if (directRoadKm === null && navigator.onLine) {
        try {
            const url = `https://router.project-osrm.org/route/v1/foot/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&alternatives=true`;
            const res = await fetch(url);
            const data = await res.json();

            if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
                const chosenRoute = data.routes[routeIdx] || data.routes[0];
                directRoadKm = parseFloat((chosenRoute.distance / 1000).toFixed(1));
                window.osrmDistanceCache[cacheKey] = directRoadKm;

                if (chosenRoute.geometry?.coordinates) {
                    let latLngs = chosenRoute.geometry.coordinates.map(c => [c[1], c[0]]);
                    if (routeIdx > 0 && !data.routes[routeIdx]) {
                        latLngs = latLngs.map(([lat, lng]) => [lat + (0.0003 * routeIdx), lng + (0.0003 * routeIdx)]);
                    }
                    window.osrmGeometryCache[cacheKey] = latLngs;
                }
            }
        } catch (e) {}
    }

    let customTotalKm = null;
    const match = findCustomRouteMatch(lat1, lng1, lat2, lng2);
    if (match) {
        if (match.mode === 'full') {
            customTotalKm = match.customKm;
        } else {
            const segRes = await fetchOsrmSegmentDistanceAndGeom(match.roadFrom, match.roadTo);
            customTotalKm = segRes
                ? parseFloat((match.customKm + segRes.km).toFixed(1))
                : getCustomRouteKmBetween(lat1, lng1, lat2, lng2);
        }
    }

    if (directRoadKm !== null && customTotalKm !== null) {
        const diff = Math.abs(directRoadKm - customTotalKm);
        const shorterKm = Math.min(directRoadKm, customTotalKm);
        if (spanEl) {
            if (diff >= 0.4) {
                spanEl.innerText = `${shorterKm} km (कस्टम: ${customTotalKm} km)`;
            } else {
                spanEl.innerText = `${shorterKm} km`;
            }
        }
        return shorterKm;
    }

    if (directRoadKm !== null) {
        if (spanEl) spanEl.innerText = `${directRoadKm} km`;
        return directRoadKm;
    }

    if (customTotalKm !== null) {
        if (spanEl) spanEl.innerText = `${customTotalKm} km`;
        return customTotalKm;
    }

    const offlineFallback = getOfflineEstimatedPathKm(lat1, lng1, lat2, lng2);
    if (offlineFallback && spanEl) spanEl.innerText = `${offlineFallback} km`;
    return offlineFallback;
}

// =========================================================
// NARMADA PARIKRAMA TAT (BANK) SYNCHRONIZATION HELPER
// =========================================================
function normalizeTatLabel(str) {
    return (str || '').toString().toLowerCase().trim().replace(/\s+/g, ' ');
}

function getNarmadaTatDirection(subRouteStr) {
    const tatName = normalizeTatLabel(subRouteStr);
    if (!tatName) return 'unknown';

    const isDakshin = tatName.includes('दक्षिण') ||
                      tatName.includes('dakshin') ||
                      tatName.includes('dakshina') ||
                      tatName.includes('south');

    const isUttar = tatName.includes('उत्तर') ||
                    tatName.includes('uttar') ||
                    tatName.includes('uttara') ||
                    tatName.includes('north');

    if (isDakshin && !isUttar) return 'dakshin';
    if (isUttar && !isDakshin) return 'uttar';
    return 'unknown';
}

function isSameNarmadaTat(padavA, padavB) {
    if (!padavA || !padavB) return false;
    const tatA = normalizeTatLabel(padavA.sub_route);
    const tatB = normalizeTatLabel(padavB.sub_route);
    if (!tatA || !tatB) return true;

    const dirA = getNarmadaTatDirection(tatA);
    const dirB = getNarmadaTatDirection(tatB);
    if (dirA !== 'unknown' && dirB !== 'unknown') {
        return dirA === dirB;
    }
    return tatA === tatB;
}

function isCorrectNarmadaDirection(fromPadav, toPadav) {
    const dir = getNarmadaTatDirection(fromPadav.sub_route);
    const fromLng = parseFloat(fromPadav.lng);
    const toLng = parseFloat(toPadav.lng);
    if (isNaN(fromLng) || isNaN(toLng)) return true;

    if (dir === 'dakshin') {
        return toLng < (fromLng - 0.0005);
    }
    if (dir === 'uttar') {
        return toLng > (fromLng + 0.0005);
    }
    return true;
}

function getPadavPreferredPathLabel(padavObj) {
    let arr = padavObj?.path_types;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr); } catch (e) { arr = []; }
    }
    if (Array.isArray(arr) && arr.length > 0) return arr[0];
    return padavObj?.sub_route || '🥾 पगडंडी / परिक्रमा मार्ग';
}

function getSyncedNextPadavsForPadav(p, isNarmadaParikrama) {
    let rawNext = p.next_padavs;
    if (typeof rawNext === 'string') {
        try { rawNext = JSON.parse(rawNext); } catch (e) { rawNext = []; }
    }
    const manualList = Array.isArray(rawNext) ? rawNext : [];

    if (isNarmadaParikrama) {
        const sameTatManual = manualList.filter(np => {
            if (window.abandonedBranchIds.has(np.id)) return false;
            const targetObj = (window.activeYatraPadavs || []).find(item => String(item.id) === String(np.id));
            if (!targetObj) return false;
            return isSameNarmadaTat(p, targetObj);
        });

        if (sameTatManual.length > 0) {
            return { list: sameTatManual, isAuto: false };
        }

        const nearCandidates = (window.activeYatraPadavs || [])
            .filter(other => {
                if (String(other.id) === String(p.id)) return false;
                if (window.passedPadavIds.has(other.id)) return false;
                if (window.abandonedBranchIds.has(other.id)) return false;
                if (!other.lat || !other.lng) return false;
                if (!isSameNarmadaTat(p, other)) return false;
                return isCorrectNarmadaDirection(p, other);
            })
            .map(other => ({
                other,
                rawDist: getDistanceInMeters(p.lat, p.lng, other.lat, other.lng)
            }))
            .sort((a, b) => a.rawDist - b.rawDist)
            .slice(0, 6);

        const sameTatCandidates = nearCandidates
            .map(({ other, rawDist }) => {
                const knownKm = getResolvedPathKmSync(p, other, null, 0);
                const sortOrderMetric = knownKm !== null ? (knownKm * 1000) : rawDist;
                return {
                    id: other.id,
                    name: other.name,
                    path: getPadavPreferredPathLabel(other) || getPadavPreferredPathLabel(p),
                    km: knownKm,
                    _sortMetric: sortOrderMetric
                };
            })
            .sort((a, b) => a._sortMetric - b._sortMetric)
            .slice(0, 1);

        return { list: sameTatCandidates, isAuto: true };
    }

    const activeManual = manualList.filter(np => !window.abandonedBranchIds.has(np.id));
    if (activeManual.length > 0) {
        return { list: activeManual, isAuto: false };
    }

    if ((window.activeYatraPadavs || []).length > 1) {
        const autoOther = window.activeYatraPadavs
            .filter(other => other.id !== p.id && !window.passedPadavIds.has(other.id) && !window.abandonedBranchIds.has(other.id) && (!p.sub_route || !other.sub_route || other.sub_route === p.sub_route))
            .map(other => ({
                other,
                rawDist: getDistanceInMeters(p.lat, p.lng, other.lat, other.lng)
            }))
            .sort((a, b) => a.rawDist - b.rawDist)
            .slice(0, 6)
            .map(({ other, rawDist }) => {
                const knownKm = getResolvedPathKmSync(p, other, null, 0);
                const sortOrderMetric = knownKm !== null ? (knownKm * 1000) : rawDist;
                return {
                    id: other.id,
                    name: other.name,
                    path: getPadavPreferredPathLabel(other) || getPadavPreferredPathLabel(p),
                    km: knownKm,
                    _sortMetric: sortOrderMetric
                };
            })
            .sort((a, b) => a._sortMetric - b._sortMetric)
            .slice(0, 1);
        return { list: autoOther, isAuto: true };
    }

    return { list: [], isAuto: false };
}

// =========================================================
// DRAGGABLE ELEMENT HELPER (FOR FLOATING BOXES / TOOLBARS)
// =========================================================
function makeElementMovable(el) {
    if (!el || el.dataset.movableAttached === '1') return;
    el.dataset.movableAttached = '1';

    let isDragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    const onStart = (clientX, clientY, target) => {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'A' || target.closest('button'))) {
            return;
        }
        const rect = el.getBoundingClientRect();
        el.style.left = rect.left + 'px';
        el.style.top = rect.top + 'px';
        el.style.bottom = 'auto';
        el.style.right = 'auto';
        el.style.transform = 'none';

        isDragging = true;
        startX = clientX;
        startY = clientY;
        origLeft = rect.left;
        origTop = rect.top;
    };

    const onMove = (clientX, clientY) => {
        if (!isDragging) return;
        const maxLeft = Math.max(0, window.innerWidth - el.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - el.offsetHeight);
        const nextLeft = Math.min(Math.max(0, origLeft + (clientX - startX)), maxLeft);
        const nextTop = Math.min(Math.max(0, origTop + (clientY - startY)), maxTop);
        el.style.left = nextLeft + 'px';
        el.style.top = nextTop + 'px';
    };

    const onEnd = () => {
        isDragging = false;
    };

    el.addEventListener('mousedown', (e) => {
        onStart(e.clientX, e.clientY, e.target);
    });
    document.addEventListener('mousemove', (e) => {
        if (isDragging) {
            e.preventDefault();
            onMove(e.clientX, e.clientY);
        }
    });
    document.addEventListener('mouseup', onEnd);

    el.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) {
            onStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
        }
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (isDragging && e.touches && e.touches.length === 1) {
            onMove(e.touches[0].clientX, e.touches[0].clientY);
        }
    }, { passive: true });
    document.addEventListener('touchend', onEnd);
}

// =========================================================
// LIVE ROUTE NAVIGATION BAR (HUD) - MOVABLE, OFFLINE READY & SHOWS PATH TYPE
// =========================================================
function updateLiveNavigationHud(originPadav, targetEntries) {
    let hud = document.getElementById('liveYatraNavHud');
    const isDrawingBusy = !!(window.isManualDrawing || window.isGpsFollowActive);

    if (isDrawingBusy || !originPadav || !Array.isArray(targetEntries) || targetEntries.length === 0) {
        if (hud) hud.style.display = 'none';
        return;
    }

    if (!hud) {
        hud = document.createElement('div');
        hud.id = 'liveYatraNavHud';
        hud.style.cssText = 'position:fixed; bottom:14px; left:50%; transform:translateX(-50%); z-index:9997; background:rgba(21, 101, 192, 0.96); color:#fff; padding:9px 14px; border-radius:12px; box-shadow:0 4px 16px rgba(0,0,0,0.4); max-width:92%; width:360px; font-family:sans-serif; font-size:12.5px; border:1.5px solid #bbdefb; cursor:move; touch-action:none;';
        document.body.appendChild(hud);
        makeElementMovable(hud);
    }

    hud.style.display = 'block';

    const hasLiveGps = !!(window.yatriLiveCoords && window.yatriLiveCoords.lat && window.yatriLiveCoords.lng);
    const originLat = hasLiveGps ? parseFloat(window.yatriLiveCoords.lat) : parseFloat(originPadav.lat);
    const originLng = hasLiveGps ? parseFloat(window.yatriLiveCoords.lng) : parseFloat(originPadav.lng);

    const rowsHtml = targetEntries.map((item, idx) => {
        let kmVal = item.liveKm;
        if (hasLiveGps && item.target && item.target.lat && item.target.lng) {
            const liveCacheKey = `live_dist_popup_${item.target.id}`;
            const customKm = getCustomRouteKmBetween(originLat, originLng, parseFloat(item.target.lat), parseFloat(item.target.lng));
            const cachedRoadKm = window.osrmDistanceCache[liveCacheKey] || null;
            if (customKm !== null && cachedRoadKm !== null) kmVal = Math.min(customKm, cachedRoadKm);
            else if (cachedRoadKm !== null) kmVal = cachedRoadKm;
            else if (customKm !== null) kmVal = customKm;
            else kmVal = getOfflineEstimatedPathKm(originLat, originLng, parseFloat(item.target.lat), parseFloat(item.target.lng));
        } else if (kmVal === null || kmVal === undefined) {
            kmVal = getOfflineEstimatedPathKm(originPadav.lat, originPadav.lng, item.target.lat, item.target.lng);
        }

        const kmStr = kmVal ? `<b>${kmVal} km</b>` : '<span>मार्ग पर</span>';
        const prefix = item.routeTagLabel
            ? `${item.routeTagLabel}: `
            : (targetEntries.length > 1 ? `विकल्प ${idx + 1}: ` : '➡️ अगला पड़ाव: ');

        const facBadges = [];
        if (item.pathLabel) facBadges.push(item.pathLabel);
        if (item.target.category !== 'Point') {
            if (item.target.bhojan_type && !item.target.bhojan_type.includes('Not')) facBadges.push('🍛 भोजन');
            if (item.target.niwas_type && !item.target.niwas_type.includes('No Stay')) facBadges.push('🛌 निवास');
            if (item.target.has_water) facBadges.push('🚰');
        } else {
            facBadges.push('📍 मार्ग बिंदु');
        }
        const facLine = facBadges.length > 0
            ? `<div style="font-size:10.5px; color:#e3f2fd; margin-top:2px;">${facBadges.join(' • ')}</div>`
            : '';

        return `
            <div style="${idx > 0 ? 'margin-top:5px; padding-top:5px; border-top:1px dashed rgba(255,255,255,0.35);' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <span onclick="focusOnPadav('${item.target.id}')" style="cursor:pointer; text-decoration:underline; font-weight:bold; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:230px;">
                        ${prefix}${item.target.name}
                    </span>
                    <span id="hud_live_km_${item.target.id}_${idx}" style="background:#ffeb3b; color:#0d47a1; padding:2px 7px; border-radius:6px; font-size:12px; white-space:nowrap;">
                        ${kmStr}
                    </span>
                </div>
                ${facLine}
            </div>
        `;
    }).join('');

    const headerLabel = hasLiveGps
        ? `📍 आपकी GPS लोकेशन से आगे (${originPadav.name})`
        : `🚩 वर्तमान चरण: <b>${originPadav.name}</b>`;

    hud.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:#bbdefb; margin-bottom:3px;">
            <span>${headerLabel}</span>
            <span style="opacity:0.85; font-size:12px;" title="खींचकर कहीं भी ले जाएं">⠿</span>
        </div>
        ${rowsHtml}
    `;
}

// =========================================================
// MY CURRENT LOCATION + ONE-TAP PAGDANDI / SATELLITE MAP TOGGLE BUTTONS
// =========================================================
function updateMyBlueLocationDot(lat, lng, flyToLocation = false) {
    window.yatriLiveCoords = { lat, lng };
    if (!window.map) return;

    if (!window.yatriLiveMarker) {
        const yatriIcon = L.divIcon({
            html: `<div style="background:#1976d2; border:3px solid white; border-radius:50%; width:18px; height:18px; box-shadow:0 0 0 5px rgba(25,118,210,0.35), 0 2px 8px rgba(0,0,0,0.5);"></div>`,
            className: '',
            iconSize: [18, 18],
            iconAnchor: [9, 9]
        });
        window.yatriLiveMarker = L.marker([lat, lng], { icon: yatriIcon, zIndexOffset: 1000 })
            .bindPopup('📍 <b>आपकी वर्तमान लोकेशन</b>')
            .addTo(window.map);
    } else {
        window.yatriLiveMarker.setLatLng([lat, lng]);
    }

    if (flyToLocation) {
        window.map.flyTo([lat, lng], 15, { duration: 1.0 });
        window.yatriLiveMarker.openPopup();
    }
}

window.togglePagdandiTrailMapLayer = function() {
    if (!window.map || !window._osmBaseTileLayer || !window._satelliteHybridGroup || !window._cyclOsmTrailTileLayer) return;
    const btn = document.getElementById('btnTogglePagdandiMap');

    window._mapModeIndex = ((window._mapModeIndex || 0) + 1) % 3;

    window.map.removeLayer(window._osmBaseTileLayer);
    window.map.removeLayer(window._satelliteHybridGroup);
    window.map.removeLayer(window._cyclOsmTrailTileLayer);

    if (window._mapModeIndex === 1) {
        window._satelliteHybridGroup.addTo(window.map);
        if (btn) {
            btn.innerText = '🛰️';
            btn.style.background = '#1565c0';
            btn.style.color = '#ffffff';
            btn.style.borderColor = '#ffffff';
            btn.title = 'सैटेलाइट व्यू चालू है (हर कच्चा रास्ता व पगडंडी साफ़ दिखेगी)';
        }
    } else if (window._mapModeIndex === 2) {
        window._cyclOsmTrailTileLayer.addTo(window.map);
        if (btn) {
            btn.innerText = '🥾';
            btn.style.background = '#2e7d32';
            btn.style.color = '#ffffff';
            btn.style.borderColor = '#ffffff';
            btn.title = 'पगडंडी व छोटे रास्ते (Trail Map) चालू है';
        }
    } else {
        window._osmBaseTileLayer.addTo(window.map);
        if (btn) {
            btn.innerText = '🛰️';
            btn.style.background = '#ffffff';
            btn.style.color = '#2e7d32';
            btn.style.borderColor = '#2e7d32';
            btn.title = 'सैटेलाइट व पगडंडी व्यू (छोटे रास्ते देखने के लिए दबाएं)';
        }
    }
};

window.locateMyCurrentPosition = function() {
    const btn = document.getElementById('btnLocateMeMap');
    if (!navigator.geolocation) {
        return alert("⚠️ आपका ब्राउज़र या मोबाइल GPS सपोर्ट नहीं करता।");
    }

    if (btn) btn.innerText = '⏳';

    if (window.yatriLiveCoords) {
        updateMyBlueLocationDot(window.yatriLiveCoords.lat, window.yatriLiveCoords.lng, true);
    }

    navigator.geolocation.getCurrentPosition(
        async (pos) => {
            if (btn) btn.innerText = '🎯';
            const lat = pos.coords.latitude;
            const lng = pos.coords.longitude;
            window.focusedOriginPadavId = null;
            updateMyBlueLocationDot(lat, lng, true);
            await syncYatriLiveLocationToDb(lat, lng, true);
            applyMapFilters();
        },
        (err) => {
            if (btn) btn.innerText = '🎯';
            if (window.yatriLiveCoords) {
                updateMyBlueLocationDot(window.yatriLiveCoords.lat, window.yatriLiveCoords.lng, true);
            } else {
                alert("⚠️ GPS लोकेशन नहीं मिल सकी। कृपया मोबाइल की Location (GPS) चालू करें।");
            }
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
};

function injectLocateMeButtonOnMap() {
    if (!document.getElementById('btnTogglePagdandiMap')) {
        const trailBtn = document.createElement('button');
        trailBtn.id = 'btnTogglePagdandiMap';
        trailBtn.type = 'button';
        trailBtn.title = 'सैटेलाइट व पगडंडी व्यू (छोटे रास्ते देखने के लिए दबाएं)';
        trailBtn.innerText = '🛰️';
        trailBtn.style.cssText = 'position:fixed; bottom:168px; right:10px; z-index:9998; width:42px; height:42px; border-radius:50%; background:#ffffff; color:#2e7d32; border:2px solid #2e7d32; font-size:19px; display:flex; align-items:center; justify-content:center; box-shadow:0 3px 10px rgba(0,0,0,0.35); cursor:pointer;';
        trailBtn.onclick = window.togglePagdandiTrailMapLayer;
        document.body.appendChild(trailBtn);
    }

    if (!document.getElementById('btnLocateMeMap')) {
        const btn = document.createElement('button');
        btn.id = 'btnLocateMeMap';
        btn.type = 'button';
        btn.title = 'मेरी वर्तमान GPS लोकेशन पर जाएं';
        btn.innerText = '🎯';
        btn.style.cssText = 'position:fixed; bottom:118px; right:10px; z-index:9998; width:42px; height:42px; border-radius:50%; background:#ffffff; color:#1976d2; border:2px solid #1976d2; font-size:20px; display:flex; align-items:center; justify-content:center; box-shadow:0 3px 10px rgba(0,0,0,0.35); cursor:pointer;';
        btn.onclick = window.locateMyCurrentPosition;
        document.body.appendChild(btn);
    }
}

// =========================================================
// SYNC BOTH REGISTERED & UNREGISTERED (GUEST) GPS TO SUPABASE
// =========================================================
async function syncYatriLiveLocationToDb(lat, lng, force = false) {
    if (!window.activeYatra || !navigator.onLine) return;
    const now = Date.now();
    if (!force && (now - window.lastDbLocationPingMs) < 15000) return;
    window.lastDbLocationPingMs = now;

    try {
        if (window.currentUser) {
            await supabaseClient
                .from('profiles')
                .update({
                    live_lat: lat,
                    live_lng: lng,
                    active_yatra_id: window.activeYatra.id,
                    last_seen_at: new Date().toISOString()
                })
                .eq('id', window.currentUser.id);
        } else {
            const visitorId = getOrCreateGuestVisitorId();
            await supabaseClient
                .from('live_visitors')
                .upsert([{
                    visitor_id: visitorId,
                    yatra_id: window.activeYatra.id,
                    live_lat: lat,
                    live_lng: lng,
                    last_seen_at: new Date().toISOString()
                }], { onConflict: 'visitor_id' });
        }
    } catch (e) {}
}

function renderSingleAdminLiveYatri(yatri, isGuest = false) {
    if (!isStrictSuperOrAdmin() || !window.map) return;
    if (!yatri || !yatri.live_lat || !yatri.live_lng) return;

    const recordId = isGuest ? ('guest_' + yatri.visitor_id) : ('user_' + yatri.id);

    if (!isGuest && window.currentUser && String(yatri.id) === String(window.currentUser.id)) return;
    if (isGuest && String(yatri.visitor_id) === String(getOrCreateGuestVisitorId())) return;

    if (!window.map.hasLayer(window.adminLiveYatrisLayer)) {
        window.adminLiveYatrisLayer.addTo(window.map);
    }

    const seenTime = yatri.last_seen_at
        ? new Date(yatri.last_seen_at).toLocaleTimeString('hi-IN', { hour: '2-digit', minute: '2-digit' })
        : 'अभी';

    const bgCol = isGuest ? '#e65100' : '#0d47a1';
    const emoji = isGuest ? '🧭' : '🚶';

    const icon = L.divIcon({
        className: '',
        html: `<div style="background:${bgCol}; color:#fff; border:2px solid #ffeb3b; border-radius:50%; width:32px; height:32px; display:flex; align-items:center; justify-content:center; font-size:16px; box-shadow:0 3px 10px rgba(0,0,0,0.5);">${emoji}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
    });

    const popupHtml = isGuest
        ? `
            <div style="font-family:sans-serif; min-width:185px; font-size:13px; line-height:1.55;">
                <b style="color:#e65100; font-size:14px;">🧭 Guest यात्री (Unregistered)</b><br>
                <span><b>🕒 अंतिम अपडेट:</b> ${seenTime}</span><br>
                <div style="margin-top:7px;">
                    <a href="https://www.google.com/maps?q=${yatri.live_lat},${yatri.live_lng}" target="_blank" style="display:block; text-align:center; background:#e65100; color:#fff; padding:5px; border-radius:5px; text-decoration:none; font-size:12px; font-weight:bold;">📍 Google Maps पर देखें</a>
                </div>
            </div>
        `
        : `
            <div style="font-family:sans-serif; min-width:190px; font-size:13px; line-height:1.55;">
                <b style="color:#0d47a1; font-size:14px;">🚶 ${yatri.full_name || 'सक्रिय यात्री'}</b><br>
                <span><b>📞 मोबाइल:</b> <a href="tel:${yatri.mobile}">${yatri.mobile || 'N/A'}</a></span><br>
                <span><b>🕒 अंतिम अपडेट:</b> ${seenTime}</span><br>
                <div style="margin-top:7px; display:flex; gap:6px;">
                    <a href="tel:${yatri.mobile}" style="flex:1; text-align:center; background:#2e7d32; color:#fff; padding:5px; border-radius:5px; text-decoration:none; font-size:12px; font-weight:bold;">📞 कॉल</a>
                    <a href="https://www.google.com/maps?q=${yatri.live_lat},${yatri.live_lng}" target="_blank" style="flex:1; text-align:center; background:#1565c0; color:#fff; padding:5px; border-radius:5px; text-decoration:none; font-size:12px; font-weight:bold;">📍 मैप</a>
                </div>
            </div>
        `;

    if (window.adminYatriMarkersMap[recordId]) {
        window.adminYatriMarkersMap[recordId].setLatLng([yatri.live_lat, yatri.live_lng]);
        window.adminYatriMarkersMap[recordId].setPopupContent(popupHtml);
    } else {
        const marker = L.marker([yatri.live_lat, yatri.live_lng], { icon }).bindPopup(popupHtml);
        marker.addTo(window.adminLiveYatrisLayer);
        window.adminYatriMarkersMap[recordId] = marker;
    }
}

async function loadAllActiveYatrisForAdmin() {
    if (!isStrictSuperOrAdmin() || !window.map || !navigator.onLine) return;

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const { data: regUsers } = await supabaseClient
        .from('profiles')
        .select('id, full_name, mobile, role, active_yatra_id, live_lat, live_lng, last_seen_at')
        .not('live_lat', 'is', null)
        .gte('last_seen_at', twoHoursAgo);

    if (Array.isArray(regUsers)) {
        regUsers.forEach(u => renderSingleAdminLiveYatri(u, false));
    }

    const { data: guestUsers } = await supabaseClient
        .from('live_visitors')
        .select('visitor_id, yatra_id, live_lat, live_lng, last_seen_at')
        .gte('last_seen_at', twoHoursAgo);

    if (Array.isArray(guestUsers)) {
        guestUsers.forEach(g => renderSingleAdminLiveYatri(g, true));
    }

    if (!window.adminYatriRealtimeSub) {
        window.adminYatriRealtimeSub = supabaseClient
            .channel('public:profiles_admin_map')
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, (payload) => {
                if (payload && payload.new && payload.new.live_lat) {
                    renderSingleAdminLiveYatri(payload.new, false);
                }
            })
            .subscribe();
    }

    if (!window.adminVisitorRealtimeSub) {
        window.adminVisitorRealtimeSub = supabaseClient
            .channel('public:live_visitors_admin_map')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'live_visitors' }, (payload) => {
                if (payload && payload.new && payload.new.live_lat) {
                    renderSingleAdminLiveYatri(payload.new, true);
                }
            })
            .subscribe();
    }
}

// =========================================================
// READ MORE MODAL: FORMATTED PARAGRAPHS, HEADINGS & BULLETS
// =========================================================
function formatPadavDescriptionHtml(rawText) {
    if (typeof formatTextToCleanHtml === 'function') {
        return formatTextToCleanHtml(rawText);
    }
    const text = (rawText || '').trim();
    if (!text) return '';
    if (/<(p|ul|ol|li|h[1-6]|br|div)\b[^>]*>/i.test(text)) return text;

    const lines = text.split(/\r?\n/);
    let htmlOutput = '';
    let inBulletList = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) {
            if (inBulletList) { htmlOutput += '</ul>'; inBulletList = false; }
            continue;
        }
        const bulletMatch = line.match(/^([-*•]|\d+\.)\s+(.*)$/);
        if (bulletMatch) {
            if (!inBulletList) {
                htmlOutput += '<ul style="margin:8px 0 12px 20px; padding:0; line-height:1.7;">';
                inBulletList = true;
            }
            htmlOutput += `<li style="margin-bottom:5px;">${bulletMatch[2]}</li>`;
        } else {
            if (inBulletList) { htmlOutput += '</ul>'; inBulletList = false; }
            if (line.endsWith(':') && line.length < 85) {
                htmlOutput += `<h4 style="margin:12px 0 5px 0; color:#d84315; font-size:15px;">${line}</h4>`;
            } else {
                htmlOutput += `<p style="margin:0 0 10px 0; line-height:1.7;">${line}</p>`;
            }
        }
    }
    if (inBulletList) htmlOutput += '</ul>';
    return htmlOutput;
}

function openPadavDetailsModal(padavId) {
    const p = (window.activeYatraPadavs || []).find(item => item.id === padavId);
    if (!p) return;

    const titleEl = document.getElementById('detailPadavTitle');
    const bodyEl = document.getElementById('detailPadavBody');
    if (titleEl) titleEl.innerText = p.name;
    if (bodyEl) {
        bodyEl.innerHTML = p.description
            ? formatPadavDescriptionHtml(p.description)
            : '<p style="color:#666;">कोई अतिरिक्त विवरण उपलब्ध नहीं है।</p>';
    }

    showModal('padavDetailModal');
}

// =========================================================
// GPS-FIRST ACTIVE ORIGIN & NEXT ASHRAM/PADAV RESOLVER
// =========================================================
function isAshramOrStayPadav(p) {
    if (!p) return false;
    const cat = (p.category || '').toLowerCase();
    const name = (p.name || '').toLowerCase();
    const stay = (p.niwas_type || '').toLowerCase();
    return cat.includes('ashram') ||
           cat.includes('dharamshala') ||
           cat.includes('mandir') ||
           name.includes('ashram') ||
           name.includes('आश्रम') ||
           name.includes('धर्मशाला') ||
           (stay && !stay.includes('no stay') && !stay.includes('none'));
}

function resolveSingleActiveOriginPadav(visibleList) {
    if (!Array.isArray(visibleList) || visibleList.length === 0) return null;

    if (window.focusedOriginPadavId) {
        const clicked = visibleList.find(p => String(p.id) === String(window.focusedOriginPadavId));
        if (clicked) return clicked;
    }

    const yatraSlug = (window.activeYatra?.slug || '').toLowerCase();
    const yatraName = (window.activeYatra?.name || '').toLowerCase();
    const isNarmadaParikrama = yatraSlug.includes('narmada') || yatraName.includes('narmada');

    // Starting point set hone ke baad jab Live GPS mile, to bar-bar starting point se nahi balki GPS se aage ki sthiti lein
    if (window.yatriLiveCoords && window.yatriLiveCoords.lat && window.yatriLiveCoords.lng) {
        const uLat = parseFloat(window.yatriLiveCoords.lat);
        const uLng = parseFloat(window.yatriLiveCoords.lng);

        const candidates = visibleList.filter(p => {
            if (!p.lat || !p.lng) return false;
            if (window.passedPadavIds.has(p.id)) return false;
            if (window.abandonedBranchIds.has(p.id)) return false;
            if (isNarmadaParikrama && window.selectedStartPadav && !isSameNarmadaTat(window.selectedStartPadav, p)) {
                return false;
            }
            return true;
        });

        const pool = candidates.length > 0 ? candidates : visibleList.filter(p => p.lat && p.lng);
        if (pool.length > 0) {
            const ashramPool = pool.filter(isAshramOrStayPadav);
            const searchPool = ashramPool.length > 0 ? ashramPool : pool;

            let bestPadav = searchPool[0];
            let bestScore = Infinity;

            for (const p of searchPool) {
                const distMeters = getDistanceInMeters(uLat, uLng, parseFloat(p.lat), parseFloat(p.lng));
                const score = distMeters < 350 ? distMeters * 0.5 : distMeters;
                if (score < bestScore) {
                    bestScore = score;
                    bestPadav = p;
                }
            }

            window.passedPadavIds.forEach(pid => {
                const oldP = (window.activeYatraPadavs || []).find(item => String(item.id) === String(pid));
                if (oldP && oldP.lat && oldP.lng) {
                    const dOld = getDistanceInMeters(uLat, uLng, parseFloat(oldP.lat), parseFloat(oldP.lng));
                    const dBest = getDistanceInMeters(uLat, uLng, parseFloat(bestPadav.lat), parseFloat(bestPadav.lng));
                    if (dOld > dBest + 800) {
                        window.passedPadavIds.delete(pid);
                    }
                }
            });

            return bestPadav;
        }
    }

    if (window.selectedStartPadav && !window.passedPadavIds.has(window.selectedStartPadav.id)) {
        const startMatch = visibleList.find(p => String(p.id) === String(window.selectedStartPadav.id));
        if (startMatch) return startMatch;
    }

    return visibleList[0];
}

// =========================================================
// YATRI LIVE PROGRESS TRACKER (WORKS 100% OFFLINE + SYNCS DAY-WISE DIARY)
// =========================================================
function processYatriLiveGpsCoordinates(uLat, uLng, accuracy = 0) {
    if (accuracy && accuracy > 150) return;

    const yatraSlug = (window.activeYatra?.slug || '').toLowerCase();
    const yatraName = (window.activeYatra?.name || '').toLowerCase();
    const isNarmadaParikrama = yatraSlug.includes('narmada') || yatraName.includes('narmada');

    if (window.ParikramaOffline && window.ParikramaOffline.isBatterySaverEnabled() && window.lastBatterySaverGpsPt) {
        const movedSinceLast = getDistanceInMeters(window.lastBatterySaverGpsPt[0], window.lastBatterySaverGpsPt[1], uLat, uLng);
        if (movedSinceLast < 20) return;
    }
    window.lastBatterySaverGpsPt = [uLat, uLng];

    updateMyBlueLocationDot(uLat, uLng, false);
    syncYatriLiveLocationToDb(uLat, uLng, false);

    if (window.ParikramaOffline && typeof window.ParikramaOffline.recordLiveGpsForDiary === 'function') {
        window.ParikramaOffline.recordLiveGpsForDiary(uLat, uLng);
    }

    if (window.map && !window.hasCenteredOnLiveGps && !window.isManualDrawing && !window.isGpsFollowActive) {
        window.hasCenteredOnLiveGps = true;
        window.map.setView([uLat, uLng], 13);
    }

    let statusChanged = false;

    if (!isUserAdminOrMod()) {
        (window.activeYatraPadavs || []).forEach(p => {
            if (!p.lat || !p.lng) return;
            const distFromPadav = getDistanceInMeters(uLat, uLng, parseFloat(p.lat), parseFloat(p.lng));

            if (distFromPadav > 500 && !window.passedPadavIds.has(p.id)) {
                const synced = getSyncedNextPadavsForPadav(p, isNarmadaParikrama);
                const nextArr = synced.list;

                const isCloserToNext = Array.isArray(nextArr) && nextArr.some(np => {
                    const targetObj = window.activeYatraPadavs.find(x => String(x.id) === String(np.id));
                    if (!targetObj || !targetObj.lat || !targetObj.lng) return false;
                    const distToNext = getDistanceInMeters(uLat, uLng, parseFloat(targetObj.lat), parseFloat(targetObj.lng));
                    return distToNext < distFromPadav;
                });

                if (isCloserToNext || (window.selectedStartPadav && String(window.selectedStartPadav.id) === String(p.id))) {
                    window.passedPadavIds.add(p.id);
                    if (window.ParikramaOffline && typeof window.ParikramaOffline.recordPadavStopInDiary === 'function') {
                        window.ParikramaOffline.recordPadavStopInDiary(p, false);
                    }
                    if (String(window.focusedOriginPadavId) === String(p.id)) {
                        window.focusedOriginPadavId = null;
                    }
                    statusChanged = true;
                }
            }
        });
    }

    if (statusChanged) {
        applyMapFilters();
    } else {
        drawAutoPadavConnectingLines(window.filteredPadavsPool);
    }
}

function triggerImmediateYatriProgressSync() {
    if (!navigator.geolocation || !window.activeYatra) return;
    window.lastBatterySaverGpsPt = null;
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            processYatriLiveGpsCoordinates(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
            syncYatriLiveLocationToDb(pos.coords.latitude, pos.coords.longitude, true);
            if (window.isGpsFollowActive && !window.isGpsPaused) {
                recordIncomingGpsFollowPoint(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, true);
            }
        },
        () => {},
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
}

function startYatriLiveProgressTracker() {
    if (!navigator.geolocation) return;

    navigator.geolocation.watchPosition(pos => {
        processYatriLiveGpsCoordinates(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
    }, err => {
        console.warn("Live GPS tracking paused:", err.message);
    }, { enableHighAccuracy: true, maximumAge: 5000 });

    if (!window._mapLifecycleSyncBound) {
        window._mapLifecycleSyncBound = true;
        const onResumeSync = () => {
            if (window.map && typeof window.map.invalidateSize === 'function') {
                setTimeout(() => window.map.invalidateSize(), 150);
            }
            if (window.isGpsFollowActive) {
                requestGpsFollowWakeLock();
                ensureGpsFollowWatcherRunning();
            }
            triggerImmediateYatriProgressSync();
        };
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') onResumeSync();
        });
        window.addEventListener('pageshow', onResumeSync);
        window.addEventListener('focus', onResumeSync);
        window.addEventListener('online', onResumeSync);
    }
}

async function initAndLoadIsolatedMap() {
    if (!window.activeYatra) return;

    window.isExplicitlyChangingStartPoint = false;

    if (window.selectedStartPadav) {
        saveUserStartPadavLocal(window.activeYatra, window.selectedStartPadav);
        if (window.yatriLiveCoords) {
            window.passedPadavIds.add(window.selectedStartPadav.id);
        }
    } else {
        const savedStart = getSavedUserStartPadavLocal(window.activeYatra);
        if (savedStart) {
            window.selectedStartPadav = savedStart;
        }
    }

    if (window.ParikramaOffline && typeof window.ParikramaOffline.ensureTodayDiaryEntry === 'function') {
        window.ParikramaOffline.ensureTodayDiaryEntry(window.activeYatra, window.selectedStartPadav?.name || '');
    }

    const badgeEl = document.getElementById('activeStartBadge');
    if (badgeEl && window.selectedStartPadav) {
        badgeEl.innerText = window.selectedStartPadav.name;
    }

    window.hasCenteredOnLiveGps = false;
    window.focusedOriginPadavId = null;

    const initialLat = window.yatriLiveCoords?.lat
        || (window.selectedStartPadav ? window.selectedStartPadav.lat : window.activeYatra.center_lat);
    const initialLng = window.yatriLiveCoords?.lng
        || (window.selectedStartPadav ? window.selectedStartPadav.lng : window.activeYatra.center_lng);
    const initialZoom = (window.yatriLiveCoords || window.selectedStartPadav) ? 13 : (window.activeYatra.default_zoom || 10);

    if (!window.map) {
        window.map = L.map('map', { zoomControl: false, maxZoom: 19, preferCanvas: true }).setView([initialLat, initialLng], initialZoom);
        L.control.zoom({ position: 'bottomright' }).addTo(window.map);

        window._osmBaseTileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© OpenStreetMap | Parikramapath'
        });

        const esriSatellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19,
            attribution: '© Esri Satellite | Parikramapath'
        });
        const esriLabels = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19
        });
        window._satelliteHybridGroup = L.layerGroup([esriSatellite, esriLabels]);

        window._cyclOsmTrailTileLayer = L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© CyclOSM / OpenStreetMap (पगडंडी व छोटे रास्ते) | Parikramapath'
        });

        window._osmBaseTileLayer.addTo(window.map);
        L.control.layers(
            {
                '🗺️ सामान्य नक्शा (OSM)': window._osmBaseTileLayer,
                '🛰️ सैटेलाइट + छोटे रास्ते (Satellite)': window._satelliteHybridGroup,
                '🥾 पगडंडी व छोटे रास्ते (Trail)': window._cyclOsmTrailTileLayer
            },
            null,
            { position: 'bottomright' }
        ).addTo(window.map);

        window.routeLayer.addTo(window.map);
        window.autoPadavLinkLayer.addTo(window.map);
        window.padavLayer.addTo(window.map);
        window.adminLiveYatrisLayer.addTo(window.map);

        window.map.on('moveend zoomend', () => {
            clearTimeout(window._viewportRenderTimer);
            window._viewportRenderTimer = setTimeout(() => {
                renderViewportPadavMarkers();
            }, 80);
        });

        injectLocateMeButtonOnMap();
        injectNextPadavPickerSearch();

        window.map.on('click', async function(e) {
            const clickLat = e.latlng.lat;
            const clickLng = e.latlng.lng;

            if (window.isManualDrawing) {
                await handleManualMapClickPoint(clickLat, clickLng);
                return;
            }

            if (window.isGpsFollowActive) return;

            if (window.isPickingEditLocation) {
                window.isPickingEditLocation = false;
                document.getElementById('map').style.cursor = '';
                document.getElementById('newPadavLat').value = clickLat.toFixed(6);
                document.getElementById('newPadavLng').value = clickLng.toFixed(6);
                showModal('addPadavModal');
                injectNextPadavPickerSearch();
                if (typeof recalculateAllAddedNextPadavs === 'function') {
                    recalculateAllAddedNextPadavs();
                }
                return;
            }

            if (window.currentUser) {
                const latStr = clickLat.toFixed(6);
                const lngStr = clickLng.toFixed(6);
                L.popup()
                    .setLatLng(e.latlng)
                    .setContent(buildQuickAddPadavPopupHtml(latStr, lngStr))
                    .openOn(window.map);
            }
        });

        startYatriLiveProgressTracker();
    } else {
        window.padavLayer.clearLayers();
        window.routeLayer.clearLayers();
        window.autoPadavLinkLayer.clearLayers();
        window.adminLiveYatrisLayer.clearLayers();
        window.adminYatriMarkersMap = {};
        window.padavMarkersMap = {};
        window.map.setView([initialLat, initialLng], initialZoom);
        injectLocateMeButtonOnMap();
    }

    setTimeout(() => { if (window.map) window.map.invalidateSize(); }, 150);

    let loadedRoutes = [];
    let loadedPadavs = window.yatraPadavsForSelection || [];

    if (navigator.onLine) {
        try {
            const { data: routes, error } = await supabaseClient
                .from('yatra_routes')
                .select('*')
                .eq('yatra_id', window.activeYatra.id);
            if (!error && Array.isArray(routes)) {
                loadedRoutes = routes;
            }
        } catch (e) {}
    }

    if ((!navigator.onLine || loadedPadavs.length === 0) && window.ParikramaOffline) {
        const offlinePack = await window.ParikramaOffline.getYatraOfflinePack(window.activeYatra.id || window.activeYatra.slug);
        if (offlinePack) {
            if (loadedPadavs.length === 0 && Array.isArray(offlinePack.padavs)) {
                loadedPadavs = offlinePack.padavs;
                window.yatraPadavsForSelection = loadedPadavs;
            }
            if (loadedRoutes.length === 0 && Array.isArray(offlinePack.routes)) {
                loadedRoutes = offlinePack.routes;
            }
        }
    }

    if (navigator.onLine && window.ParikramaOffline && loadedPadavs.length > 0) {
        setTimeout(() => {
            window.ParikramaOffline.saveYatraOfflinePack(window.activeYatra, loadedPadavs, loadedRoutes);
        }, 1200);
    }

    window.activeCustomRoutes = loadedRoutes;
    invalidateCustomRouteCaches();
    renderCustomRoutesOnMap();

    window.activeYatraPadavs = loadedPadavs;
    if (window.selectedStartPadav && window.activeYatraPadavs.length > 0) {
        const freshMatch = window.activeYatraPadavs.find(item => String(item.id) === String(window.selectedStartPadav.id));
        if (freshMatch) window.selectedStartPadav = freshMatch;
    }
    renderIsolatedPadavs(window.activeYatraPadavs, true);

    if (isStrictSuperOrAdmin()) {
        setTimeout(loadAllActiveYatrisForAdmin, 600);
    }

    restoreActiveGpsFollowIfNeeded();
}

async function drawAutoPadavConnectingLines(visibleList) {
    if (!window.autoPadavLinkLayer) return;

    const yatraSlug = (window.activeYatra?.slug || '').toLowerCase();
    const yatraName = (window.activeYatra?.name || '').toLowerCase();
    const isNarmadaParikrama = yatraSlug.includes('narmada') || yatraName.includes('narmada');

    const currentOriginPadav = resolveSingleActiveOriginPadav(visibleList);
    if (!currentOriginPadav || !currentOriginPadav.lat || !currentOriginPadav.lng) {
        window.autoPadavLinkLayer.clearLayers();
        updateLiveNavigationHud(null, []);
        return;
    }

    const synced = getSyncedNextPadavsForPadav(currentOriginPadav, isNarmadaParikrama);
    const nextPadavsArr = synced.list;
    if (!Array.isArray(nextPadavsArr) || nextPadavsArr.length === 0) {
        window.autoPadavLinkLayer.clearLayers();
        updateLiveNavigationHud(null, []);
        return;
    }

    const branchColors = ['#2e7d32', '#1565c0', '#6a1b9a'];
    const hudEntries = [];
    const now = Date.now();
    const shouldQueryLiveOsrm = navigator.onLine && ((now - window.lastLiveNavCalcMs) > 10000);
    if (shouldQueryLiveOsrm) window.lastLiveNavCalcMs = now;

    const validTargets = nextPadavsArr
        .map((np, idx) => {
            const targetP = window.activeYatraPadavs.find(item => String(item.id) === String(np.id));
            if (!targetP || !targetP.lat || !targetP.lng) return null;
            if (isNarmadaParikrama && !isSameNarmadaTat(currentOriginPadav, targetP)) return null;
            if (isNarmadaParikrama && synced.isAuto && !isCorrectNarmadaDirection(currentOriginPadav, targetP)) return null;
            return { np, targetP, idx };
        })
        .filter(Boolean);

    if (validTargets.length === 0) {
        window.autoPadavLinkLayer.clearLayers();
        updateLiveNavigationHud(null, []);
        return;
    }

    window.autoPadavLinkLayer.clearLayers();

    for (const item of validTargets) {
        const { np, targetP, idx } = item;
        const pathLabelText = np.path || getPadavPreferredPathLabel(targetP);
        const pathStyleInfo = getPathTypeStyleInfo(pathLabelText, branchColors[idx % branchColors.length]);
        const hasLiveGps = !!(window.yatriLiveCoords && window.yatriLiveCoords.lat && window.yatriLiveCoords.lng);

        const lat1 = parseFloat(currentOriginPadav.lat);
        const lng1 = parseFloat(currentOriginPadav.lng);
        const lat2 = parseFloat(targetP.lat);
        const lng2 = parseFloat(targetP.lng);

        let directRoadKm = null;
        let directRoadCoords = null;

        if (hasLiveGps && navigator.onLine) {
            const liveCacheKey = `live_road_${targetP.id}`;
            if (window.osrmGeometryCache[liveCacheKey] && !shouldQueryLiveOsrm) {
                directRoadKm = window.osrmDistanceCache[liveCacheKey];
                directRoadCoords = window.osrmGeometryCache[liveCacheKey];
            } else {
                try {
                    const url = `https://router.project-osrm.org/route/v1/foot/${window.yatriLiveCoords.lng},${window.yatriLiveCoords.lat};${lng2},${lat2}?overview=full&geometries=geojson`;
                    const res = await fetch(url);
                    const data = await res.json();
                    if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
                        directRoadKm = parseFloat((data.routes[0].distance / 1000).toFixed(1));
                        directRoadCoords = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
                        window.osrmDistanceCache[liveCacheKey] = directRoadKm;
                        window.osrmGeometryCache[liveCacheKey] = directRoadCoords;
                    }
                } catch (e) {}
            }
        }

        if (directRoadKm === null) {
            const pairCacheKey = `${currentOriginPadav.id}_${targetP.id}_${idx}`;
            if (window.osrmGeometryCache[pairCacheKey] && window.osrmDistanceCache[pairCacheKey]) {
                directRoadKm = window.osrmDistanceCache[pairCacheKey];
                directRoadCoords = window.osrmGeometryCache[pairCacheKey];
            } else if (navigator.onLine) {
                await fetchRealRoadKmAsync(currentOriginPadav, targetP, idx);
                directRoadKm = window.osrmDistanceCache[pairCacheKey] || getOfflineEstimatedPathKm(lat1, lng1, lat2, lng2);
                directRoadCoords = window.osrmGeometryCache[pairCacheKey] || [[lat1, lng1], [lat2, lng2]];
            } else {
                const startPt = hasLiveGps ? [window.yatriLiveCoords.lat, window.yatriLiveCoords.lng] : [lat1, lng1];
                directRoadKm = getOfflineEstimatedPathKm(startPt[0], startPt[1], lat2, lng2);
                directRoadCoords = [startPt, [lat2, lng2]];
            }
        }

        const customMatch = findCustomRouteMatch(lat1, lng1, lat2, lng2);
        let customTotalKm = null;
        let customDrawCoords = null;

        if (customMatch) {
            if (customMatch.mode === 'full') {
                customTotalKm = customMatch.customKm;
                customDrawCoords = customMatch.customCoords;
            } else {
                const segRes = await fetchOsrmSegmentDistanceAndGeom(customMatch.roadFrom, customMatch.roadTo);
                customTotalKm = segRes
                    ? parseFloat((customMatch.customKm + segRes.km).toFixed(1))
                    : getCustomRouteKmBetween(lat1, lng1, lat2, lng2);
                const roadSegCoords = segRes ? segRes.latLngs : [customMatch.roadFrom, customMatch.roadTo];
                customDrawCoords = Array.isArray(customMatch.customCoords) && customMatch.customCoords.length >= 2
                    ? (customMatch.mode === 'partial_from_start'
                        ? [...customMatch.customCoords, ...roadSegCoords]
                        : [...roadSegCoords, ...customMatch.customCoords])
                    : roadSegCoords;
            }
        }

        const buildTooltip = (kmValue, labelPrefix = '') => {
            const kmText = kmValue ? ` • <b>${kmValue} km</b>` : '';
            const branchTag = labelPrefix ? `<b>[${labelPrefix}]</b> ` : (validTargets.length > 1 ? `<b>[विकल्प ${idx + 1}]</b> ` : '');
            return `${branchTag}<b>➡️ ${currentOriginPadav.name} ➔ ${targetP.name}</b><br><small>${pathStyleInfo.label}${kmText}</small>`;
        };

        const primaryStyle = {
            color: pathStyleInfo.color,
            weight: 4.5,
            opacity: 0.85,
            dashArray: pathStyleInfo.dashArray
        };

        const altCustomStyle = {
            color: '#6a1b9a',
            weight: 4,
            opacity: 0.75,
            dashArray: '5, 9'
        };

        if (customTotalKm !== null && directRoadKm !== null) {
            const isDirectClearlyShorter = (directRoadKm + 0.3) < customTotalKm;
            const isCustomClearlyShorter = (customTotalKm + 0.3) < directRoadKm;

            if (isDirectClearlyShorter) {
                if (directRoadCoords) {
                    L.polyline(directRoadCoords, primaryStyle)
                        .bindPopup(buildTooltip(directRoadKm, 'छोटा मार्ग'))
                        .addTo(window.autoPadavLinkLayer);
                }
                if (customDrawCoords) {
                    L.polyline(customDrawCoords, altCustomStyle)
                        .bindPopup(buildTooltip(customTotalKm, customMatch?.routeName || 'कस्टम मार्ग'))
                        .addTo(window.autoPadavLinkLayer);
                }
                hudEntries.push({ target: targetP, liveKm: directRoadKm, routeTagLabel: 'छोटा मार्ग', pathLabel: pathStyleInfo.label });
                hudEntries.push({ target: targetP, liveKm: customTotalKm, routeTagLabel: 'कस्टम मार्ग', pathLabel: customMatch?.routeName || 'कस्टम मार्ग' });
            } else if (isCustomClearlyShorter) {
                if (customDrawCoords) {
                    L.polyline(customDrawCoords, primaryStyle)
                        .bindPopup(buildTooltip(customTotalKm, customMatch?.routeName || 'कस्टम मार्ग'))
                        .addTo(window.autoPadavLinkLayer);
                }
                hudEntries.push({ target: targetP, liveKm: customTotalKm, pathLabel: pathStyleInfo.label });
            } else {
                if (customDrawCoords) {
                    L.polyline(customDrawCoords, primaryStyle)
                        .bindPopup(buildTooltip(customTotalKm, customMatch?.routeName || 'कस्टम मार्ग'))
                        .addTo(window.autoPadavLinkLayer);
                }
                hudEntries.push({ target: targetP, liveKm: customTotalKm, pathLabel: pathStyleInfo.label });
            }
        } else if (customTotalKm !== null) {
            if (customDrawCoords) {
                L.polyline(customDrawCoords, primaryStyle)
                    .bindPopup(buildTooltip(customTotalKm, customMatch?.routeName || 'कस्टम मार्ग'))
                    .addTo(window.autoPadavLinkLayer);
            }
            hudEntries.push({ target: targetP, liveKm: customTotalKm, pathLabel: pathStyleInfo.label });
        } else {
            if (directRoadCoords) {
                L.polyline(directRoadCoords, primaryStyle)
                    .bindPopup(buildTooltip(directRoadKm))
                    .addTo(window.autoPadavLinkLayer);
            }
            hudEntries.push({ target: targetP, liveKm: directRoadKm, pathLabel: pathStyleInfo.label });
        }
    }

    updateLiveNavigationHud(currentOriginPadav, hudEntries);
}

// =========================================================
// LIVE GPS DISTANCE FROM USER TO SELECTED PADAV
// =========================================================
function getLiveDistanceFromMeHtml(p) {
    if (!p || !p.lat || !p.lng) return '';

    if (!window.yatriLiveCoords || !window.yatriLiveCoords.lat || !window.yatriLiveCoords.lng) {
        return `
            <div style="background:#e3f2fd; border:1px solid #90caf9; color:#0d47a1; padding:5px 8px; border-radius:6px; margin:6px 0; font-size:11.5px; display:flex; justify-content:space-between; align-items:center;">
                <span>📍 आपकी लोकेशन से यहाँ की दूरी:</span>
                <button type="button" onclick="locateMyCurrentPosition()" style="background:#1565c0; color:#fff; border:none; padding:2px 7px; border-radius:4px; font-size:11px; font-weight:bold; cursor:pointer;">🎯 GPS चालू करें</button>
            </div>
        `;
    }

    const uLat = parseFloat(window.yatriLiveCoords.lat);
    const uLng = parseFloat(window.yatriLiveCoords.lng);
    const pLat = parseFloat(p.lat);
    const pLng = parseFloat(p.lng);

    const straightMeters = getDistanceInMeters(uLat, uLng, pLat, pLng);
    let distBadgeText = '';

    if (straightMeters < 60) {
        distBadgeText = 'आप यहीं पर हैं (< 60m)';
    } else {
        const liveCacheKey = `live_dist_popup_${p.id}`;
        const customKm = getCustomRouteKmBetween(uLat, uLng, pLat, pLng);
        const cachedRoadKm = window.osrmDistanceCache[liveCacheKey] || null;

        let bestKm = null;
        if (customKm !== null && cachedRoadKm !== null) {
            bestKm = Math.min(customKm, cachedRoadKm);
        } else if (cachedRoadKm !== null) {
            bestKm = cachedRoadKm;
        } else if (customKm !== null) {
            bestKm = customKm;
        } else {
            bestKm = getOfflineEstimatedPathKm(uLat, uLng, pLat, pLng);
        }

        distBadgeText = straightMeters < 1000
            ? `${Math.round(straightMeters)} मीटर (~${bestKm} km)`
            : `${bestKm} km`;
    }

    return `
        <div style="background:#e3f2fd; border-left:3px solid #1565c0; color:#0d47a1; padding:5px 8px; border-radius:5px; margin:6px 0; font-size:12px; display:flex; justify-content:space-between; align-items:center;">
            <span>📍 <b>आपकी लोकेशन से यहाँ की दूरी:</b></span>
            <span id="live_dist_from_me_${p.id}" style="background:#1565c0; color:#fff; padding:2px 7px; border-radius:4px; font-weight:bold; font-size:11.5px;">
                ${distBadgeText}
            </span>
        </div>
    `;
}

async function updateLiveDistanceFromMeBadgeAsync(p) {
    if (!p || !p.lat || !p.lng || !navigator.onLine) return;
    if (!window.yatriLiveCoords || !window.yatriLiveCoords.lat || !window.yatriLiveCoords.lng) return;

    const badgeEl = document.getElementById(`live_dist_from_me_${p.id}`);
    if (!badgeEl) return;

    const uLat = parseFloat(window.yatriLiveCoords.lat);
    const uLng = parseFloat(window.yatriLiveCoords.lng);
    const pLat = parseFloat(p.lat);
    const pLng = parseFloat(p.lng);

    if (getDistanceInMeters(uLat, uLng, pLat, pLng) < 60) return;

    const liveCacheKey = `live_dist_popup_${p.id}`;
    let roadKm = window.osrmDistanceCache[liveCacheKey] || null;

    if (roadKm === null) {
        try {
            const url = `https://router.project-osrm.org/route/v1/foot/${uLng},${uLat};${pLng},${pLat}?overview=false`;
            const res = await fetch(url);
            const data = await res.json();
            if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
                roadKm = parseFloat((data.routes[0].distance / 1000).toFixed(1));
                window.osrmDistanceCache[liveCacheKey] = roadKm;
            }
        } catch (e) {}
    }

    const customKm = getCustomRouteKmBetween(uLat, uLng, pLat, pLng);
    let finalKm = roadKm;
    if (roadKm !== null && customKm !== null) {
        finalKm = Math.min(roadKm, customKm);
    } else if (customKm !== null) {
        finalKm = customKm;
    }

    if (finalKm !== null && document.getElementById(`live_dist_from_me_${p.id}`)) {
        document.getElementById(`live_dist_from_me_${p.id}`).innerText = `${finalKm} km`;
    }
}

// =========================================================
// LAZY POPUP HTML BUILDER (ONLY RUNS WHEN USER TAPS A MARKER)
// =========================================================
function buildPadavPopupHtmlOnDemand(p) {
    const adminMode = isUserAdminOrMod();
    const isLoggedInUser = !!window.currentUser;
    const isStart = window.selectedStartPadav && String(window.selectedStartPadav.id) === String(p.id);
    const isPointOnly = (p.category === 'Point');
    const isPending = (p.status === 'pending');

    const yatraSlug = (window.activeYatra?.slug || '').toLowerCase();
    const yatraName = (window.activeYatra?.name || '').toLowerCase();
    const isNarmadaParikrama = yatraSlug.includes('narmada') || yatraName.includes('narmada');

    const pendingBadge = isPending
        ? `<div style="background:#fff3e0; color:#e65100; border:1px solid #ffb74d; padding:3px 6px; border-radius:4px; font-size:11px; font-weight:bold; margin-bottom:5px; text-align:center;">⏳ Admin Approval Pending</div>`
        : '';

    const startTag = isStart
        ? `<div style="background:#2e7d32; color:white; padding:4px; border-radius:4px; font-size:11px; font-weight:bold; margin-bottom:5px; text-align:center;">🚩 प्रारंभिक पड़ाव (Set)</div>`
        : `<button type="button" onclick="setManualStartPadav('${p.id}')" style="width:100%; background:#e8f5e9; color:#1b5e20; border:1px solid #a5d6a7; padding:4px 6px; border-radius:4px; font-size:11px; font-weight:bold; margin-bottom:6px; cursor:pointer;">🚩 इसे प्रारंभिक पड़ाव (Start) बनाएं</button>`;

    const liveDistFromMeHtml = getLiveDistanceFromMeHtml(p);

    let descriptionPreviewHtml = '';
    if (p.description && p.description.trim().length > 0) {
        const cleanOneLine = p.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        descriptionPreviewHtml = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; background:#fff8e1; border-left:3px solid #ff9800; padding:4px 7px; border-radius:4px; margin:5px 0;">
                <span style="font-size:12px; color:#333; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1;">
                    ${cleanOneLine}
                </span>
                <button type="button" onclick="openPadavDetailsModal('${p.id}')" style="background:none; border:none; color:#d84315; font-size:11px; font-weight:bold; text-decoration:underline; cursor:pointer; white-space:nowrap; padding:0;">
                    Read more
                </button>
            </div>
        `;
    }

    const amenities = [
        p.has_water ? '🚰 पानी' : '',
        p.has_toilet ? '🚻 शौचालय' : '',
        p.has_medical ? '💊 मेडिकल' : ''
    ].filter(Boolean).join(' • ');

    let pathTypesArr = p.path_types;
    if (typeof pathTypesArr === 'string') {
        try { pathTypesArr = JSON.parse(pathTypesArr); } catch(e) { pathTypesArr = []; }
    }
    const pathsHtml = (Array.isArray(pathTypesArr) && pathTypesArr.length > 0)
        ? `<p style="margin:4px 0; font-size:12px;"><b>मार्ग प्रकार:</b> ${pathTypesArr.join(', ')}</p>`
        : '';

    const facilitySectionHtml = isPointOnly
        ? `<p style="margin:4px 0; font-size:12px; color:#37474f; background:#eceff1; padding:5px 7px; border-radius:4px;">📍 <b>मार्ग बिंदु / लैंडमार्क</b> (यहाँ भोजन या ठहरने की व्यवस्था नहीं है)</p>`
        : `
            <p style="margin:3px 0; font-size:12px;"><b>${safeT('bhojan', 'भोजन')}:</b> ${p.bhojan_type || '-'}</p>
            <p style="margin:3px 0; font-size:12px;"><b>${safeT('niwas', 'निवास')}:</b> ${p.niwas_type || '-'}</p>
            <p style="margin:3px 0; font-size:12px; color:#2e7d32;"><b>सुविधाएं:</b> ${amenities || 'सामान्य'}</p>
        `;

    const synced = getSyncedNextPadavsForPadav(p, isNarmadaParikrama);
    const finalNextList = synced.list;
    const isAutoSuggested = synced.isAuto;

    let nextOptionsHtml = '';
    if (finalNextList.length > 0) {
        const tatLabelText = (isNarmadaParikrama && p.sub_route) ? ` (${p.sub_route})` : '';
        const boxTitle = isAutoSuggested
            ? `➡️ इसी तट${tatLabelText} के अगले पड़ाव:`
            : (finalNextList.length > 1 ? `➡️ आगे जाने के ${finalNextList.length} रास्ते${tatLabelText}:` : `➡️ आगे जाने का रास्ता${tatLabelText}:`);

        nextOptionsHtml = `
            <div style="background:#f1f8e9; padding:7px; border-radius:6px; margin:7px 0; border-left:3px solid #2e7d32;">
                <b style="font-size:11px; color:#2e7d32;">${boxTitle}</b>` +
                finalNextList.map((np, idx) => {
                    const targetP = window.activeYatraPadavs.find(item => String(item.id) === String(np.id));
                    let targetFacilities = '';
                    if (targetP) {
                        if (targetP.category === 'Point') {
                            targetFacilities = `<div style="font-size:11px; color:#546e7a; margin-top:2px; padding-left:8px;">📍 मार्ग बिंदु (Landmark)</div>`;
                        } else {
                            const fList = [
                                targetP.bhojan_type && !targetP.bhojan_type.includes('Not') ? `🍛 ${targetP.bhojan_type}` : '',
                                targetP.niwas_type && !targetP.niwas_type.includes('No Stay') ? `🛌 ${targetP.niwas_type}` : '',
                                targetP.has_water ? '🚰' : '',
                                targetP.has_toilet ? '🚻' : '',
                                targetP.has_medical ? '💊' : ''
                            ].filter(Boolean).join(' • ');
                            targetFacilities = `<div style="font-size:11px; color:#333; margin-top:2px; padding-left:8px;">सुविधा: ${fList || 'सामान्य'}</div>`;
                        }
                    }

                    const resolvedKm = targetP ? getResolvedPathKmSync(p, targetP, np.km, idx) : (np.km || null);
                    const kmSpanId = targetP ? `km_badge_${p.id}_${targetP.id}_${idx}` : '';
                    const kmLabel = resolvedKm ? `${resolvedKm} km` : 'मार्ग पर';

                    const routeTag = finalNextList.length > 1 ? `<span style="font-size:10px; background:#e8f5e9; color:#1b5e20; padding:1px 4px; border-radius:3px; margin-right:3px;">मार्ग ${idx + 1}</span>` : '• ';

                    return `
                        <div style="font-size:12px; margin-top:5px; padding-top:4px; border-top:1px dashed #c5e1a5;">
                            ${routeTag}<span onclick="focusOnPadav('${np.id}')" style="color:#d84315; text-decoration:underline; cursor:pointer; font-weight:bold;">
                                ${np.name}
                            </span> 
                            <span style="color:#1b5e20; font-weight:bold;">(${np.path || ''} • <span id="${kmSpanId}">${kmLabel}</span>)</span>
                            ${targetFacilities}
                        </div>
                    `;
                }).join('') + 
            `</div>`;
    }

    let actionBtnsHtml = '';
    if (adminMode) {
        actionBtnsHtml = `
            <div style="display:flex; gap:6px; margin-top:8px; border-top:1px dashed #ccc; padding-top:8px;">
                <button onclick="openEditPadavModal('${p.id}')" style="flex:1; background:#ffc107; color:#000; border:none; padding:6px; border-radius:4px; font-size:12px; font-weight:bold; cursor:pointer;">✏️ Edit</button>
                <button onclick="deletePadav('${p.id}')" style="flex:1; background:#dc3545; color:#fff; border:none; padding:6px; border-radius:4px; font-size:12px; font-weight:bold; cursor:pointer;">🗑️ Delete</button>
            </div>
        `;
    } else if (isLoggedInUser) {
        actionBtnsHtml = `
            <div style="margin-top:8px; border-top:1px dashed #ccc; padding-top:8px;">
                <button onclick="openEditPadavModal('${p.id}')" style="width:100%; background:#ffc107; color:#000; border:none; padding:6px; border-radius:4px; font-size:12px; font-weight:bold; cursor:pointer;">✏️ जानकारी सुधारें (Edit)</button>
            </div>
        `;
    }

    const visitedBtnHtml = window.ParikramaVisited
        ? window.ParikramaVisited.getActionButtonHtml(p.id)
        : '';

    return {
        html: `
            <div style="min-width:225px; max-width:265px; font-family:sans-serif;">
                ${pendingBadge}
                ${startTag}
                <span style="font-size:11px; background:#fff3e0; color:#e65100; padding:2px 6px; border-radius:4px; font-weight:bold;">${p.sub_route || window.activeYatra.name}</span>
                <h4 style="margin:6px 0 4px 0; color:#222; font-size:15px;">${p.name}</h4>
                ${liveDistFromMeHtml}
                ${descriptionPreviewHtml}
                ${pathsHtml}
                ${facilitySectionHtml}
                ${p.contact_no ? `<p style="margin:4px 0; font-size:12px;"><b>📞 संपर्क:</b> ${p.contact_person || ''} (<a href="tel:${p.contact_no}">${p.contact_no}</a>)</p>` : ''}
                ${nextOptionsHtml}
                ${visitedBtnHtml}
                <a href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=walking" target="_blank" style="display:block; text-align:center; background:#1976d2; color:white; padding:6px; border-radius:5px; text-decoration:none; font-size:12px; font-weight:bold; margin-top:8px;">🥾 Google Maps पैदल मार्ग देखें</a>
                ${actionBtnsHtml}
            </div>
        `,
        nextList: finalNextList
    };
}

function createSinglePadavMarker(p) {
    const isStart = window.selectedStartPadav && String(window.selectedStartPadav.id) === String(p.id);
    const isPointOnly = (p.category === 'Point');
    const isPending = (p.status === 'pending');

    const emoji = isStart ? '🚩' : (
        p.category === 'Mandir' ? '🛕' :
        (p.category === 'Annakshetra' ? '🍛' :
        (p.category === 'Medical' ? '🏥' :
        (isPointOnly ? '📍' : '🛌')))
    );
    const borderCol = isStart ? '#2e7d32' : (isPending ? '#ff9800' : (isPointOnly ? '#546e7a' : (window.activeYatra?.theme_color || '#d84315')));
    const size = isStart ? 38 : (isPointOnly ? 26 : 30);

    const icon = L.divIcon({
        html: `<div style="background:white; border:3px solid ${borderCol}; border-radius:50%; width:${size}px; height:${size}px; display:flex; align-items:center; justify-content:center; font-size:${isPointOnly ? 14 : 17}px; box-shadow:0 3px 8px rgba(0,0,0,0.4);">${emoji}</div>`,
        className: '',
        iconSize: [size, size]
    });

    const marker = L.marker([p.lat, p.lng], { icon });
    marker.bindPopup(() => buildPadavPopupHtmlOnDemand(p).html);

    marker.on('click', () => {
        if (String(window.focusedOriginPadavId) !== String(p.id)) {
            window.focusedOriginPadavId = p.id;
            drawAutoPadavConnectingLines(window.filteredPadavsPool);
        }
    });

    marker.on('popupopen', () => {
        const built = buildPadavPopupHtmlOnDemand(p);
        marker.setPopupContent(built.html);
        updateLiveDistanceFromMeBadgeAsync(p);
        built.nextList.forEach((np, idx) => {
            const targetP = window.activeYatraPadavs.find(item => String(item.id) === String(np.id));
            if (targetP) {
                fetchRealRoadKmAsync(p, targetP, idx);
            }
        });
    });

    return marker;
}

// =========================================================
// VIEWPORT VIRTUALIZATION: MOBILE PAR SIRF VISIBLE SCREEN KE MARKERS RENDER KAREIN
// =========================================================
function renderViewportPadavMarkers(forceRebuild = false) {
    if (!window.padavLayer || !window.map) return;

    const list = window.filteredPadavsPool || [];
    const bounds = window.map.getBounds().pad(0.35);
    const zoom = window.map.getZoom();

    if (forceRebuild) {
        window.padavLayer.clearLayers();
        window.padavMarkersMap = {};
        if (window.ParikramaVisited) window.ParikramaVisited.clearRegistry();
    }

    const startId = window.selectedStartPadav ? String(window.selectedStartPadav.id) : null;
    const focusedId = window.focusedOriginPadavId ? String(window.focusedOriginPadavId) : null;

    const maxMarkersAllowed = zoom >= 12 ? 220 : (zoom >= 10 ? 130 : 75);
    let renderedCount = 0;
    const neededIds = new Set();

    for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (!p.lat || !p.lng) continue;

        const pidStr = String(p.id);
        const isPriority = (pidStr === startId || pidStr === focusedId);

        if (!isPriority) {
            if (!bounds.contains([p.lat, p.lng])) continue;
            if (zoom < 11 && p.category === 'Point') continue;
            if (renderedCount >= maxMarkersAllowed) continue;
        }

        neededIds.add(pidStr);
        renderedCount++;

        if (!window.padavMarkersMap[p.id]) {
            const marker = createSinglePadavMarker(p);
            window.padavMarkersMap[p.id] = marker;
            if (window.ParikramaVisited) {
                window.ParikramaVisited.attachToMarker(window.padavLayer, marker, p);
            } else {
                marker.addTo(window.padavLayer);
            }
        }
    }

    Object.keys(window.padavMarkersMap).forEach(idKey => {
        if (!neededIds.has(String(idKey))) {
            const m = window.padavMarkersMap[idKey];
            if (m && window.padavLayer.hasLayer(m)) {
                window.padavLayer.removeLayer(m);
            }
            delete window.padavMarkersMap[idKey];
        }
    });
}

function renderIsolatedPadavs(list, forceRebuild = true) {
    if (!window.padavLayer || !Array.isArray(list)) return;

    const adminMode = isUserAdminOrMod();
    window.filteredPadavsPool = adminMode
        ? list
        : list.filter(p => !window.passedPadavIds.has(p.id) && !window.abandonedBranchIds.has(p.id));

    drawAutoPadavConnectingLines(window.filteredPadavsPool);
    renderViewportPadavMarkers(forceRebuild);
}

function focusOnPadav(padavId) {
    const targetPadav = window.activeYatraPadavs.find(p => String(p.id) === String(padavId));
    if (targetPadav && window.map) {
        window.focusedOriginPadavId = targetPadav.id;
        window.map.setView([targetPadav.lat, targetPadav.lng], 13);
        applyMapFilters();
        let refreshedMarker = window.padavMarkersMap[padavId];
        if (!refreshedMarker) {
            refreshedMarker = createSinglePadavMarker(targetPadav);
            window.padavMarkersMap[padavId] = refreshedMarker;
            refreshedMarker.addTo(window.padavLayer);
        }
        refreshedMarker.openPopup();
    }
}

function applyMapFilters() {
    const subVal = document.getElementById('subRouteFilter').value;
    const catVal = document.getElementById('categoryFilter').value;

    const filtered = window.activeYatraPadavs.filter(p =>
        (subVal === 'all' || p.sub_route === subVal) &&
        (catVal === 'all' || p.category === catVal)
    );
    renderIsolatedPadavs(filtered, true);
}

// =========================================================
// 1. SEPARATE FUNCTION: MANUAL POINT-TO-POINT LINE DRAWER
// =========================================================
function startManualLineDrawing() {
    if (window.isGpsFollowActive) cancelGpsFollowRecording();

    window.editingCustomRouteId = null;
    window.isManualDrawing = true;
    window.manualDrawnPoints = [];
    window.manualHistoryStack = [];

    const hud = document.getElementById('liveYatraNavHud');
    if (hud) hud.style.display = 'none';

    const toolbar = document.getElementById('manualDrawToolbar');
    if (toolbar) {
        toolbar.style.display = 'block';
        toolbar.style.cursor = 'move';
        makeElementMovable(toolbar);
    }
    document.getElementById('manualPointsCount').innerText = '0 points';
    document.getElementById('manualDrawStatus').innerText = 'मैप पर एक बिंदु से दूसरे बिंदु तक क्लिक करके लाइन खींचें।';
}

function startRouteDrawing() {
    startManualLineDrawing();
}

async function handleManualMapClickPoint(lat, lng) {
    const snapChk = document.getElementById('chkSnapToRoad');
    const useRoadSnap = snapChk ? snapChk.checked : true;
    const statusEl = document.getElementById('manualDrawStatus');

    if (window.manualDrawnPoints.length === 0 || !useRoadSnap || !navigator.onLine) {
        window.manualDrawnPoints.push([lat, lng]);
        window.manualHistoryStack.push(1);
        updateManualTempLine();
        if (statusEl) statusEl.innerText = 'अगले बिंदु पर क्लिक करें।';
        return;
    }

    const prevPt = window.manualDrawnPoints[window.manualDrawnPoints.length - 1];
    if (statusEl) statusEl.innerHTML = '<span style="color:#0288d1;">⏳ पगडंडी/सड़क के अनुसार लाइन जोड़ी जा रही है...</span>';

    try {
        const url = `https://router.project-osrm.org/route/v1/foot/${prevPt[1]},${prevPt[0]};${lng},${lat}?overview=full&geometries=geojson`;
        const res = await fetch(url);
        const data = await res.json();

        if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
            const snapped = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]).slice(1);
            if (snapped.length > 0) {
                window.manualDrawnPoints.push(...snapped);
                window.manualHistoryStack.push(snapped.length);
                updateManualTempLine();
                if (statusEl) statusEl.innerHTML = '<span style="color:#2e7d32;">✅ जुड़ गया। अगला बिंदु चुनें या सेव करें।</span>';
                return;
            }
        }
    } catch (e) {}

    window.manualDrawnPoints.push([lat, lng]);
    window.manualHistoryStack.push(1);
    updateManualTempLine();
    if (statusEl) statusEl.innerText = 'बिंदु जोड़ा गया।';
}

function updateManualTempLine() {
    document.getElementById('manualPointsCount').innerText = `${window.manualDrawnPoints.length} points`;
    if (window.manualTempLine) window.map.removeLayer(window.manualTempLine);
    if (window.manualDrawnPoints.length > 0) {
        window.manualTempLine = L.polyline(window.manualDrawnPoints, {
            color: '#2e7d32',
            weight: 4,
            opacity: 0.78,
            dashArray: '8, 6'
        }).addTo(window.map);
    }
}

function undoManualDrawPoint() {
    if (window.manualDrawnPoints.length === 0) return;
    const count = window.manualHistoryStack.pop() || 1;
    window.manualDrawnPoints.splice(-count, count);
    updateManualTempLine();
}

function cancelManualLineDrawing() {
    window.isManualDrawing = false;
    window.editingCustomRouteId = null;
    window.manualDrawnPoints = [];
    window.manualHistoryStack = [];
    if (window.manualTempLine) window.map.removeLayer(window.manualTempLine);
    document.getElementById('manualDrawToolbar').style.display = 'none';
    applyMapFilters();
}

async function saveManualDrawnRoute() {
    if (window.manualDrawnPoints.length < 2) return alert("कम से कम 2 बिंदु चुनें।");

    const isEditing = window.editingCustomRouteId !== null;
    const existingRoute = isEditing
        ? (window.activeCustomRoutes || []).find((r, i) => {
            const k = r.id !== undefined && r.id !== null ? r.id : `idx_${i}`;
            return String(k) === String(window.editingCustomRouteId);
        })
        : null;

    const defaultName = existingRoute ? (existingRoute.route_name || '') : '';
    const routeName = prompt("इस मार्ग का नाम लिखें (जैसे: ओंकारेश्वर से मोरटक्का पगडंडी):", defaultName);
    if (!routeName) return;

    const subRoute = document.getElementById('subRouteFilter').value !== 'all'
        ? document.getElementById('subRouteFilter').value
        : (existingRoute?.sub_route || window.activeYatra.sub_routes?.[0] || 'Main Route');

    if (isEditing && existingRoute) {
        const updatedObj = {
            ...existingRoute,
            sub_route: subRoute,
            route_name: routeName,
            coordinates: [...window.manualDrawnPoints]
        };

        if (existingRoute.id !== undefined && existingRoute.id !== null) {
            const { data, error } = await supabaseClient
                .from('yatra_routes')
                .update({
                    sub_route: updatedObj.sub_route,
                    route_name: updatedObj.route_name,
                    coordinates: updatedObj.coordinates
                })
                .eq('id', existingRoute.id)
                .select()
                .single();
            if (error) return alert("Route update error: " + error.message);
            Object.assign(existingRoute, data || updatedObj);
        } else {
            Object.assign(existingRoute, updatedObj);
        }

        invalidateCustomRouteCaches();

        if (window.ParikramaOffline) {
            setTimeout(() => {
                window.ParikramaOffline.saveYatraOfflinePack(window.activeYatra, window.activeYatraPadavs, window.activeCustomRoutes);
            }, 500);
        }

        renderCustomRoutesOnMap();
        cancelManualLineDrawing();
        alert("✅ आपका कस्टम मार्ग अपडेट हो गया है!");
        return;
    }

    const newRouteObj = {
        yatra_id: window.activeYatra.id,
        sub_route: subRoute,
        route_name: routeName,
        coordinates: [...window.manualDrawnPoints],
        color: window.activeYatra.theme_color || '#d84315'
    };

    const { data, error } = await supabaseClient.from('yatra_routes').insert([newRouteObj]).select().single();
    if (error) return alert("Route save error: " + error.message);

    window.activeCustomRoutes.push(data || newRouteObj);
    invalidateCustomRouteCaches();

    if (window.ParikramaOffline) {
        setTimeout(() => {
            window.ParikramaOffline.saveYatraOfflinePack(window.activeYatra, window.activeYatraPadavs, window.activeCustomRoutes);
        }, 500);
    }

    renderCustomRoutesOnMap();
    cancelManualLineDrawing();
    alert("✅ आपका कस्टम मार्ग और उसकी सटीक दूरी सेव हो गई है!");
}

// =========================================================
// 2. SEPARATE FUNCTION: GPS FOLLOW RECORDER (SCREEN-OFF & APP-SWITCH PROOF)
// =========================================================
function recordIncomingGpsFollowPoint(lat, lng, acc = 15, isFromResume = false) {
    if (!window.isGpsFollowActive || window.isGpsPaused) return;
    const statusEl = document.getElementById('gpsFollowStatus');
    const now = Date.now();

    if (acc && acc > 50) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#e65100;">⚠️ GPS सिग्नल कमज़ोर (±${Math.round(acc)}m), स्थिर होने की प्रतीक्षा...</span>`;
        return;
    }

    if (window.map) window.map.panTo([lat, lng]);

    if (!window.lastValidGpsPt) {
        window.lastValidGpsPt = [lat, lng];
        window.lastValidGpsTime = now;
        window.gpsRecordedPoints.push([lat, lng]);
        updateGpsTempLine();
        saveGpsFollowStateLocal();
        if (statusEl) statusEl.innerHTML = `<span style="color:#2e7d32;">🟢 GPS रिकॉर्डिंग चालू (±${Math.round(acc)}m सटीक)</span>`;
        return;
    }

    const distMoved = getDistanceInMeters(window.lastValidGpsPt[0], window.lastValidGpsPt[1], lat, lng);
    const timeDiffSec = Math.max((now - window.lastValidGpsTime) / 1000, 1);
    const speedMps = distMoved / timeDiffSec;

    if (distMoved < 10) return;

    const maxJumpMeters = isFromResume ? 2500 : 180;
    if (distMoved > maxJumpMeters || speedMps > 30) {
        console.warn(`GPS Jump Blocked: ${Math.round(distMoved)}m`);
        if (statusEl) statusEl.innerHTML = `<span style="color:#d84315;">🛡️ GPS जंप रोका गया (${Math.round(distMoved)}m उछाल फ़िल्टर)</span>`;
        return;
    }

    window.lastValidGpsPt = [lat, lng];
    window.lastValidGpsTime = now;
    window.gpsRecordedPoints.push([lat, lng]);
    updateGpsTempLine();
    saveGpsFollowStateLocal();

    if (statusEl) statusEl.innerHTML = `<span style="color:#2e7d32;">🟢 मार्ग लगातार रिकॉर्ड हो रहा है (±${Math.round(acc)}m)</span>`;
}

function ensureGpsFollowWatcherRunning() {
    if (!window.isGpsFollowActive || !navigator.geolocation) return;

    if (window.gpsWatchId === null) {
        window.gpsWatchId = navigator.geolocation.watchPosition(pos => {
            recordIncomingGpsFollowPoint(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, false);
        }, err => {
            const statusEl = document.getElementById('gpsFollowStatus');
            if (statusEl) statusEl.innerHTML = `<span style="color:#dc3545;">❌ GPS त्रुटि: ${err.message}</span>`;
        }, {
            enableHighAccuracy: true,
            maximumAge: 0,
            timeout: 15000
        });
    }

    if (!window.gpsBackupInterval) {
        window.gpsBackupInterval = setInterval(() => {
            if (!window.isGpsFollowActive || window.isGpsPaused || !navigator.geolocation) return;
            navigator.geolocation.getCurrentPosition(
                (pos) => recordIncomingGpsFollowPoint(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, true),
                () => {},
                { enableHighAccuracy: true, timeout: 8000, maximumAge: 3000 }
            );
        }, 10000);
    }
}

function restoreActiveGpsFollowIfNeeded() {
    const saved = loadGpsFollowStateLocal();
    if (!saved || !saved.active || !Array.isArray(saved.points)) return;
    if (saved.yatraId && window.activeYatra && String(saved.yatraId) !== String(window.activeYatra.id)) return;

    window.isGpsFollowActive = true;
    window.isGpsPaused = !!saved.paused;
    window.gpsRecordedPoints = saved.points;
    window.lastValidGpsPt = saved.lastPt || (saved.points.length > 0 ? saved.points[saved.points.length - 1] : null);
    window.lastValidGpsTime = saved.lastTime || Date.now();

    const hud = document.getElementById('liveYatraNavHud');
    if (hud) hud.style.display = 'none';

    const gpsToolbar = document.getElementById('gpsFollowToolbar');
    if (gpsToolbar) {
        gpsToolbar.style.display = 'block';
        gpsToolbar.style.cursor = 'move';
        makeElementMovable(gpsToolbar);
    }

    const pauseBtn = document.getElementById('btnPauseResumeGps');
    const statusEl = document.getElementById('gpsFollowStatus');
    if (window.isGpsPaused) {
        if (pauseBtn) {
            pauseBtn.innerText = '▶️ फिर चालू करें';
            pauseBtn.style.background = '#2e7d32';
        }
        if (statusEl) statusEl.innerText = '⏸️ GPS रिकॉर्डिंग रुकी हुई है।';
    } else {
        if (pauseBtn) {
            pauseBtn.innerText = '⏸️ रोकें';
            pauseBtn.style.background = '#ff9800';
        }
        if (statusEl) statusEl.innerHTML = '<span style="color:#2e7d32;">🟢 बैकग्राउंड GPS रिकॉर्डिंग फिर से जुड़ गई है...</span>';
    }

    updateGpsTempLine();
    requestGpsFollowWakeLock();
    ensureGpsFollowWatcherRunning();
}

function startGpsFollowRecording() {
    if (window.isManualDrawing) cancelManualLineDrawing();

    if (!navigator.geolocation) {
        return alert("आपका मोबाइल/ब्राउज़र GPS सपोर्ट नहीं करता।");
    }

    window.isGpsFollowActive = true;
    window.isGpsPaused = false;
    window.gpsRecordedPoints = [];
    window.lastValidGpsPt = null;
    window.lastValidGpsTime = 0;
    saveGpsFollowStateLocal();
    requestGpsFollowWakeLock();

    const hud = document.getElementById('liveYatraNavHud');
    if (hud) hud.style.display = 'none';

    const gpsToolbar = document.getElementById('gpsFollowToolbar');
    if (gpsToolbar) {
        gpsToolbar.style.display = 'block';
        gpsToolbar.style.cursor = 'move';
        makeElementMovable(gpsToolbar);
    }
    document.getElementById('gpsPointsCount').innerText = '0 points';
    const statusEl = document.getElementById('gpsFollowStatus');
    const pauseBtn = document.getElementById('btnPauseResumeGps');
    if (pauseBtn) {
        pauseBtn.innerText = '⏸️ रोकें';
        pauseBtn.style.background = '#ff9800';
    }
    if (statusEl) statusEl.innerHTML = '<span style="color:#0288d1;">📡 सटीक GPS सिग्नल की प्रतीक्षा...</span>';

    ensureGpsFollowWatcherRunning();
    triggerImmediateYatriProgressSync();
}

function pauseResumeGpsFollow() {
    window.isGpsPaused = !window.isGpsPaused;
    saveGpsFollowStateLocal();
    const btn = document.getElementById('btnPauseResumeGps');
    const statusEl = document.getElementById('gpsFollowStatus');
    if (window.isGpsPaused) {
        btn.innerText = '▶️ फिर चालू करें';
        btn.style.background = '#2e7d32';
        statusEl.innerText = '⏸️ GPS रिकॉर्डिंग रुकी हुई है।';
    } else {
        btn.innerText = '⏸️ रोकें';
        btn.style.background = '#ff9800';
        statusEl.innerText = '🟢 GPS रिकॉर्डिंग फिर से चालू...';
        requestGpsFollowWakeLock();
        ensureGpsFollowWatcherRunning();
        triggerImmediateYatriProgressSync();
    }
}

function updateGpsTempLine() {
    document.getElementById('gpsPointsCount').innerText = `${window.gpsRecordedPoints.length} points`;
    if (window.gpsTempLine) window.map.removeLayer(window.gpsTempLine);
    if (window.gpsRecordedPoints.length > 0) {
        window.gpsTempLine = L.polyline(window.gpsRecordedPoints, {
            color: '#0288d1',
            weight: 4,
            opacity: 0.78
        }).addTo(window.map);
    }
}

function cancelGpsFollowRecording() {
    window.isGpsFollowActive = false;
    window.isGpsPaused = false;
    saveGpsFollowStateLocal();
    releaseGpsFollowWakeLock();
    if (window.gpsWatchId !== null) {
        navigator.geolocation.clearWatch(window.gpsWatchId);
        window.gpsWatchId = null;
    }
    if (window.gpsBackupInterval !== null) {
        clearInterval(window.gpsBackupInterval);
        window.gpsBackupInterval = null;
    }
    window.gpsRecordedPoints = [];
    if (window.gpsTempLine) window.map.removeLayer(window.gpsTempLine);
    document.getElementById('gpsFollowToolbar').style.display = 'none';
    applyMapFilters();
}

async function saveGpsFollowedRoute() {
    if (window.gpsRecordedPoints.length < 2) return alert("कम से कम 2 GPS बिंदु रिकॉर्ड होने दें।");
    const routeName = prompt("इस GPS मार्ग का नाम लिखें:");
    if (!routeName) return;

    const subRoute = document.getElementById('subRouteFilter').value !== 'all'
        ? document.getElementById('subRouteFilter').value
        : (window.activeYatra.sub_routes?.[0] || 'Main Route');

    const newRouteObj = {
        yatra_id: window.activeYatra.id,
        sub_route: subRoute,
        route_name: routeName,
        coordinates: [...window.gpsRecordedPoints],
        color: '#0288d1'
    };

    const { data, error } = await supabaseClient.from('yatra_routes').insert([newRouteObj]).select().single();
    if (error) return alert("Save Error: " + error.message);

    window.activeCustomRoutes.push(data || newRouteObj);
    invalidateCustomRouteCaches();

    if (window.ParikramaOffline) {
        setTimeout(() => {
            window.ParikramaOffline.saveYatraOfflinePack(window.activeYatra, window.activeYatraPadavs, window.activeCustomRoutes);
        }, 500);
    }

    renderCustomRoutesOnMap();
    cancelGpsFollowRecording();
    alert("✅ GPS द्वारा रिकॉर्ड किया गया मार्ग और उसकी सटीक दूरी सेव हो गई है!");
}
