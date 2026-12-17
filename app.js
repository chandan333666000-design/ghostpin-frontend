/* GHOSTPIN — Production Frontend (Supabase Free Tier + LocalStorage Fallback) */
(() => {
  "use strict";

  // =========================================================================
  // SUPABASE CONFIGURATION (CONNECTED TO LIVE PROJECT)
  // =========================================================================
  const SUPABASE_URL = "https://lvcmcsocpltqsndanfuo.supabase.co";
  const SUPABASE_ANON_KEY = "sb_publishable_0CPdmFx6No4qD50wZsRd-A_6lG_zcsu";
  const MEDIA_BUCKET = "ghostpin-media";

  const $ = (id) => document.getElementById(id);
  const STORE_KEY = "ghostpin_v2";
  const DEFAULT_CENTER = [12.9716, 77.5946]; // Bengaluru demo fallback
  const GEOFENCE_METERS = 5;
  const PROX_RING_METERS = 4.5;
  const PHOTO_MAX_BYTES = 500 * 1024;      // 500 KB max compressed photo
  const VIDEO_MAX_BYTES = 5 * 1024 * 1024; // 5 MB max video (Supabase free-tier safe)
  const VIDEO_MAX_SECONDS = 10;
  const VOICE_MAX_SECONDS = 15;
  const COLORS = { friend: "#00f5d4", mystery: "#ff2a6d", capsule: "#9b5de5", public: "#ffc857" };

  const hasSupabaseConfig = Boolean(
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    /^https?:\/\//i.test(SUPABASE_URL.trim()) &&
    !SUPABASE_URL.includes("YOUR_") &&
    !SUPABASE_ANON_KEY.includes("YOUR_")
  );

  let sb = null;
  if (hasSupabaseConfig && window.supabase?.createClient) {
    try {
      sb = window.supabase.createClient(SUPABASE_URL.trim(), SUPABASE_ANON_KEY.trim());
    } catch (err) {
      console.warn("Supabase init failed, falling back to local mode:", err);
      sb = null;
    }
  }
  const isLiveSupabase = () => Boolean(sb);

  const demoFriends = [
    { id: "f_arjun", name: "Arjun", tag: "@arjun", color: "#00f5d4", online: true },
    { id: "f_rohan", name: "Rohan", tag: "@rohan", color: "#9b5de5", online: true },
    { id: "f_meghana", name: "Meghana", tag: "@meghana", color: "#ff2a6d", online: false }
  ];

  const seedDrops = [
    {
      id: "seed_1", mediaType: "text", title: "TEXT NOTE",
      content: "You're doing better than you think. Keep going.", caption: "", mediaUrl: "",
      lat: DEFAULT_CENTER[0] + 0.0018, lng: DEFAULT_CENTER[1] + 0.0012,
      createdAt: Date.now() - 1000 * 60 * 18, expiresAt: Date.now() + 1000 * 60 * 60 * 2,
      unlockAt: null, recipientTags: [], isPublic: true, mystery: false, clue: "",
      senderName: "Arjun", senderTag: "@arjun", senderColor: "#00f5d4", unlocked: false, owner: false
    },
    {
      id: "seed_2", mediaType: "text", title: "MYSTERY DROP",
      content: "The best ideas happen when you step outside. Make something real.", caption: "", mediaUrl: "",
      lat: DEFAULT_CENTER[0] - 0.0013, lng: DEFAULT_CENTER[1] - 0.0017,
      createdAt: Date.now() - 1000 * 60 * 45, expiresAt: Date.now() + 1000 * 60 * 60 * 22,
      unlockAt: null, recipientTags: [], isPublic: true, mystery: true, clue: "Where the streets cross.",
      senderName: "Anonymous", senderTag: "@ghost", senderColor: "#ff2a6d", unlocked: false, owner: false
    },
    {
      id: "seed_3", mediaType: "text", title: "TIME CAPSULE",
      content: "A message from another moment. Open it when the date arrives.", caption: "", mediaUrl: "",
      lat: DEFAULT_CENTER[0] + 0.0004, lng: DEFAULT_CENTER[1] - 0.0024,
      createdAt: Date.now() - 1000 * 60 * 90, expiresAt: Date.now() + 1000 * 60 * 60 * 24 * 5,
      unlockAt: Date.now() + 1000 * 60 * 60 * 24, recipientTags: [], isPublic: true, mystery: false, clue: "",
      senderName: "Meghana", senderTag: "@meghana", senderColor: "#9b5de5", unlocked: false, owner: false
    }
  ];

  // Local persistence (works seamlessly without Supabase keys)
  const Store = {
    read() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || null; } catch { return null; } },
    write(data) { try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* quota guard */ } },
    init() {
      let d = this.read();
      if (!d) {
        d = {
          user: null,
          friends: isLiveSupabase() ? [] : [...demoFriends],
          drops: isLiveSupabase() ? [] : [...seedDrops],
          crowns: 0,
          unlocked: [],
          demoMode: !isLiveSupabase(),
          demoIndex: 0
        };
        this.write(d);
      } else if (isLiveSupabase()) {
        // Strip any local sandbox seed drops/friends when live Supabase is active
        d.drops = (d.drops || []).filter((x) => !String(x.id).startsWith("seed_") && !String(x.id).startsWith("d_"));
        d.friends = (d.friends || []).filter((f) => !String(f.id).startsWith("f_"));
        this.write(d);
      }
      return d;
    },
    get() { return this.read() || this.init(); },
    patch(p) { const d = this.get(); Object.assign(d, p); this.write(d); return d; },
    update(fn) { const d = this.get(); fn(d); this.write(d); return d; }
  };

  // IndexedDB + in-memory Map for local fallback media blobs
  const LocalMediaDB = (() => {
    const mem = new Map();
    let dbPromise = null;
    function openDB() {
      if (dbPromise) return dbPromise;
      if (!window.indexedDB) return Promise.resolve(null);
      dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open("ghostpin_media_db", 1);
          req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains("blobs")) req.result.createObjectStore("blobs"); };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
      return dbPromise;
    }
    return {
      async put(id, blob) {
        mem.set(id, blob);
        const db = await openDB();
        if (!db) return;
        await new Promise((resolve) => {
          try {
            const tx = db.transaction("blobs", "readwrite");
            tx.objectStore("blobs").put(blob, id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          } catch { resolve(); }
        });
      },
      async get(id) {
        if (mem.has(id)) return mem.get(id);
        const db = await openDB();
        if (!db) return null;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction("blobs", "readonly");
            const req = tx.objectStore("blobs").get(id);
            req.onsuccess = () => { if (req.result) mem.set(id, req.result); resolve(req.result || null); };
            req.onerror = () => resolve(null);
          } catch { resolve(null); }
        });
      }
    };
  })();

  let state = Store.init();
  let map = null, miniMap = null, playerMarker = null, playerCircle = null, miniProxCircle = null, miniPlayerMarker = null, dropLayers = new Map(), miniDropLayers = new Map();
  let currentPosition = null, lastGpsFix = null, watchId = null, realtimeChannel = null;
  let activeDrop = null, selectedType = "text", selectedExpiry = "2h", selectedColor = "#00f5d4";
  let pendingInviteTag = null;
  let userHeadingDeg = 0, hasCompassHeading = false, arTouchYawOffset = 0, arPitchDeg = 65, arTouchPitchOffset = 0, wasInRangeInAR = false, compassListener = null;

  // Media recording & capture state
  let micStream = null, voiceRecorder = null, audioChunks = [], voiceBlob = null, voicePreviewUrl = null, voiceTimer = null, voiceSeconds = 0;
  let photoStream = null, photoFacing = "environment", photoBlob = null, photoPreviewUrl = null;
  let videoStream = null, videoFacing = "environment", videoRecorder = null, videoChunks = [], videoBlob = null, videoPreviewUrl = null, videoTimer = null, videoSeconds = 0, videoDurationSec = 0;
  let cameraStream = null, orientationHandler = null, activeRevealObjectUrl = null;

  const demoPath = [
    DEFAULT_CENTER,
    [DEFAULT_CENTER[0] + 0.00035, DEFAULT_CENTER[1] + 0.0004],
    [DEFAULT_CENTER[0] + 0.00075, DEFAULT_CENTER[1] + 0.0007],
    [DEFAULT_CENTER[0] + 0.0011, DEFAULT_CENTER[1] + 0.0003],
    [DEFAULT_CENTER[0] + 0.0014, DEFAULT_CENTER[1] - 0.0003]
  ];

  // Utilities
  const escapeHTML = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const tagBase = (name) => name.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 14) || "player";
  const makeTag = (name) => `@${tagBase(name)}#${Math.floor(1000 + Math.random() * 9000)}`;
  const normalizeTag = (raw) => {
    const clean = String(raw || "").trim().replace(/^@+/, "");
    return clean ? `@${clean}` : "";
  };
  const distanceMeters = (a, b) => {
    const R = 6371000, toRad = (v) => (v * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lng - a.lng);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  };
  const bearingDegrees = (a, b) => {
    const toRad = (v) => (v * Math.PI) / 180, toDeg = (v) => (v * 180) / Math.PI;
    const lat1 = toRad(a.lat), lat2 = toRad(b.lat), dLon = toRad(b.lng - a.lng);
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  };
  const angleDelta = (targetDeg, headingDeg) => ((targetDeg - headingDeg + 540) % 360) - 180;
  const cardinalDir = (deg) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  const position = () => currentPosition || { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] };
  const fmtDistance = (n) => (n < 1000 ? `${Math.round(n)}m` : `${(n / 1000).toFixed(1)}km`);
  const fmtBytes = (b) => (b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`);
  const timeLeft = (ts) => {
    if (!ts || !Number.isFinite(ts)) return "∞";
    const s = Math.max(0, Math.floor((ts - Date.now()) / 1000));
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  const localDateTimeMin = (offsetMs = 60000) => {
    const d = new Date(Date.now() + offsetMs);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  function toast(message, kind = "info") {
    const el = document.createElement("div");
    el.className = `toast${kind === "error" ? " error" : ""}`;
    el.textContent = message;
    $("toastStack").append(el);
    setTimeout(() => el.remove(), 3500);
  }

  function openModal(id) { $(id).classList.remove("hidden"); }
  function closeModal(id) {
    $(id).classList.add("hidden");
    if (id === "createSheet") stopAllCreateStreams();
  }
  function setAvatar(el, name, color) {
    el.textContent = (name || "G").trim().charAt(0).toUpperCase();
    el.style.background = color || "#00f5d4";
    el.style.setProperty("--avatar", color || "#00f5d4");
  }

  function updateSyncUI() {
    const badge = $("syncBadge");
    const note = $("profileSyncNote");
    if (isLiveSupabase()) {
      badge.textContent = "SUPABASE LIVE";
      badge.classList.add("live");
      if (note) note.textContent = "REALTIME CLOUD SYNC ACTIVE · 30M GEOFENCE VERIFIED";
    } else {
      badge.textContent = "LOCAL MODE";
      badge.classList.remove("live");
      if (note) note.textContent = "LOCAL SANDBOX ACTIVE · ADD SUPABASE KEYS IN APP.JS FOR LIVE SYNC";
    }

    const demoActive = Boolean(state.demoMode);
    $("demoButton").classList.toggle("active", demoActive);
    $("demoStepButton").classList.toggle("hidden", !demoActive);
    $("liveIndicator").classList.toggle("demo", demoActive);
    $("liveIndicator").innerHTML = demoActive ? "<span></span> DEMO WALK" : "<span></span> LIVE FIELD";
  }

  function syncIdentity() {
    const u = state.user;
    if (!u) return;
    $("topTag").textContent = u.tag;
    setAvatar($("topAvatar"), u.name, u.color);
    $("inviteTag").textContent = u.tag;
    $("profileName").textContent = u.name.toUpperCase();
    $("profileTag").textContent = u.tag;
    setAvatar($("profileAvatar"), u.name, u.color);
    $("crownCount").textContent = state.crowns || 0;
    $("statDrops").textContent = state.drops.filter((d) => d.owner || d.senderTag?.toLowerCase() === u.tag.toLowerCase()).length;
    $("statUnlocked").textContent = state.unlocked.length;
    $("statCrowns").textContent = state.crowns || 0;
    updateSyncUI();
  }

  function updateMinimapVisibility() {
    const mm = $("tacticalMinimap");
    if (!mm) return;
    const hide = !$("onboardingModal").classList.contains("hidden") || !$("mediaRevealStage").classList.contains("hidden");
    mm.classList.toggle("hidden", hide);
    if (!hide && miniMap) setTimeout(() => miniMap.invalidateSize(), 60);
  }

  function showOnboarding(edit = false) {
    if (edit && state.user) {
      $("displayName").value = state.user.name;
      selectedColor = state.user.color;
      document.querySelectorAll(".color-swatch").forEach((b) => b.classList.toggle("selected", b.dataset.color === selectedColor));
      $("tagPreview").textContent = state.user.tag;
    } else {
      updateTagPreview();
    }
    openModal("onboardingModal");
    updateMinimapVisibility();
    setTimeout(() => $("displayName").focus(), 60);
  }

  function updateTagPreview() {
    if (state.user) { $("tagPreview").textContent = state.user.tag; return; }
    const n = $("displayName").value.trim() || "player";
    $("tagPreview").textContent = `@${tagBase(n)}#····`;
  }

  async function completeOnboarding() {
    const name = $("displayName").value.trim();
    if (name.length < 2) {
      toast("ADD A DISPLAY NAME (2+ CHARACTERS)", "error");
      $("displayName").focus();
      return;
    }
    const old = state.user;
    const user = { name: name.slice(0, 18), tag: old?.tag || makeTag(name), color: selectedColor };
    Store.patch({ user });
    state = Store.get();
    closeModal("onboardingModal");
    updateMinimapVisibility();
    syncIdentity();
    toast(old ? "IDENTITY UPDATED" : `WELCOME TO THE FIELD, ${name.toUpperCase()}`);

    if (isLiveSupabase()) {
      await syncUserToSupabase(user);
      await loadSupabaseState();
      subscribeRealtime();
    }
    if (!map) initMap();
    if (pendingInviteTag) {
      const tag = pendingInviteTag;
      pendingInviteTag = null;
      await addFriendByTag(tag, { fromInvite: true });
    }
  }

  // =========================================================================
  // MAP & GEOLOCATION (Esri World Dark Gray Base + Reference Labels)
  // =========================================================================
  function initMap() {
    if (map) return;
    map = L.map("map", { zoomControl: false, attributionControl: true, preferCanvas: true }).setView(DEFAULT_CENTER, 17);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16,
      maxZoom: 20,
      zIndex: 1,
      attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
    }).addTo(map);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16,
      maxZoom: 20,
      zIndex: 2
    }).addTo(map);

    playerMarker = L.marker(DEFAULT_CENTER, {
      icon: L.divIcon({ className: "", html: '<div class="player-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      zIndexOffset: 1000
    }).addTo(map);
    playerCircle = L.circle(DEFAULT_CENTER, {
      radius: GEOFENCE_METERS, color: "#00f5d4", weight: 1, opacity: 0.32, fillColor: "#00f5d4", fillOpacity: 0.035
    }).addTo(map);

    map.on("click", (e) => {
      if (state.demoMode) {
        currentPosition = { lat: e.latlng.lat, lng: e.latlng.lng };
        updatePlayerPosition(false);
        toast("DEMO POSITION MOVED");
      }
    });

    initMiniMap();
    startCompassTracking();
    renderDrops();
    startLocation();
    updateSyncUI();
    updateMinimapVisibility();
  }

  function initMiniMap() {
    if (miniMap || !$("miniMap")) return;
    miniMap = L.map("miniMap", {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      preferCanvas: true
    }).setView(DEFAULT_CENTER, 18);

    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16,
      maxZoom: 20,
      zIndex: 1
    }).addTo(miniMap);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16,
      maxZoom: 20,
      zIndex: 2
    }).addTo(miniMap);

    miniProxCircle = L.circle(DEFAULT_CENTER, {
      radius: PROX_RING_METERS,
      color: "#00f5d4",
      weight: 1.5,
      opacity: 0.75,
      fillColor: "#00f5d4",
      fillOpacity: 0.12,
      interactive: false
    }).addTo(miniMap);

    miniPlayerMarker = L.marker(DEFAULT_CENTER, {
      icon: L.divIcon({
        className: "",
        html: '<div class="mini-player-marker"><div class="mini-player-cone" id="miniMapCone"></div><div class="mini-player-core"></div></div>',
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      }),
      zIndexOffset: 900,
      interactive: false
    }).addTo(miniMap);

    renderMiniDrops();
  }

  function dropIconGlyph(d) {
    if (d.unlockAt) return "∞";
    return d.mediaType === "photo" ? "◉" : d.mediaType === "video" ? "▶" : d.mediaType === "voice" ? "◖" : "✎";
  }

  function dropTypeShort(d) {
    if (d.unlockAt) return "CAPSULE";
    return d.mediaType === "photo" ? "PHOTO" : d.mediaType === "video" ? "VIDEO" : d.mediaType === "voice" ? "VOICE" : "TEXT";
  }

  function updateHeadingUI() {
    const effective = (userHeadingDeg + arTouchYawOffset + 360) % 360;
    const cone = $("miniHeadingCone");
    if (cone) cone.style.transform = `translate(-50%, -50%) rotate(${effective}deg)`;
    const mapCone = $("miniMapCone");
    if (mapCone) mapCone.style.transform = `translate(-50%, -50%) rotate(${effective}deg)`;
    const degEl = $("miniHeadingDeg");
    if (degEl) degEl.textContent = `${cardinalDir(effective)} ${Math.round(effective)}°`;
    if (!$("arScreen").classList.contains("hidden")) updateARHuntHUD();
  }

  function startCompassTracking() {
    if (compassListener) return;
    compassListener = (e) => {
      if (typeof e.beta === "number" && Number.isFinite(e.beta)) {
        arPitchDeg = Math.max(0, Math.min(130, e.beta));
      }
      let deg = null;
      if (typeof e.webkitCompassHeading === "number" && Number.isFinite(e.webkitCompassHeading)) {
        deg = e.webkitCompassHeading;
      } else if (e.alpha != null && (e.absolute === true || e.type === "deviceorientationabsolute")) {
        deg = (360 - e.alpha) % 360;
      }
      if (deg == null || !Number.isFinite(deg)) {
        if (!$("arScreen").classList.contains("hidden")) updateARHuntHUD();
        return;
      }
      hasCompassHeading = true;
      userHeadingDeg = (deg + 360) % 360;
      updateHeadingUI();
    };
    window.addEventListener("deviceorientationabsolute", compassListener, true);
    window.addEventListener("deviceorientation", compassListener, true);
  }

  function getHuntTarget() {
    const list = visibleDrops();
    if (!list.length) return null;
    if (activeDrop) {
      const still = list.find((d) => d.id === activeDrop.id);
      if (still) return still;
    }
    const pos = position();
    return [...list].sort((a, b) => distanceMeters(pos, a) - distanceMeters(pos, b))[0] || null;
  }

  function renderRadarDropStrip() {
    const strip = $("radarDropStrip");
    if (!strip) return;
    const pos = position();
    const sorted = [...visibleDrops()].sort((a, b) => distanceMeters(pos, a) - distanceMeters(pos, b));
    const target = getHuntTarget();
    const countEl = $("radarCountBadge");
    if (countEl) {
      const expanded = $("tacticalMinimap")?.classList.contains("expanded");
      countEl.textContent = expanded ? `${sorted.length} DROP${sorted.length === 1 ? "" : "S"}` : "";
    }
    if (!sorted.length) {
      strip.innerHTML = '<div class="radar-empty">NO ACTIVE DROPS NEARBY</div>';
      return;
    }
    strip.innerHTML = sorted.map((d) => {
      const dist = distanceMeters(pos, { lat: d.lat, lng: d.lng });
      const inRange = dist <= GEOFENCE_METERS;
      const color = dropColor(d);
      const isTarget = Boolean(target && target.id === d.id);
      const sub = d.mystery ? (d.clue || "MYSTERY SIGNAL") : (d.caption || d.content || `${d.senderName}`);
      return `<button type="button" class="radar-drop-chip${isTarget ? " active" : ""}" data-drop-id="${escapeHTML(d.id)}" style="--chip:${color}">
        <div class="radar-drop-chip-top"><span>${dropIconGlyph(d)} ${dropTypeShort(d)}</span><span>${inRange ? "READY" : "LOCKED"}</span></div>
        <strong>${inRange ? `≤ ${GEOFENCE_METERS}m` : fmtDistance(dist)}</strong>
        <small>${escapeHTML(sub)}</small>
      </button>`;
    }).join("");
  }

  function selectRadarDrop(id) {
    const found = visibleDrops().find((d) => d.id === id);
    if (!found) return;
    activeDrop = found;
    wasInRangeInAR = false;
    collapseMinimap();
    map?.flyTo([found.lat, found.lng], 18, { animate: true, duration: 0.45 });
    renderMiniDrops();
    updateMinimap();
    if (!$("arScreen").classList.contains("hidden")) {
      updateARHuntHUD();
      toast(`TARGET LOCKED · ${dropTypeShort(found)}`);
    } else {
      openAR();
    }
  }

  function renderMiniDrops() {
    if (!miniMap) return;
    miniDropLayers.forEach((layer) => miniMap.removeLayer(layer));
    miniDropLayers.clear();
    const expanded = $("tacticalMinimap")?.classList.contains("expanded");
    const pos = position();
    const target = getHuntTarget();

    visibleDrops().forEach((d) => {
      const color = dropColor(d);
      const isTarget = Boolean(target && target.id === d.id);
      const dist = distanceMeters(pos, { lat: d.lat, lng: d.lng });
      const html = expanded
        ? `<div class="mini-blip-pin${isTarget ? " target" : ""}" style="--blip:${color}"><b>${dropIconGlyph(d)}</b><span>${fmtDistance(dist)}</span></div>`
        : `<div class="mini-blip${isTarget ? " target" : ""}" style="--blip:${color}"></div>`;

      const icon = L.divIcon({
        className: "",
        html,
        iconSize: expanded ? [0, 0] : [isTarget ? 13 : 10, isTarget ? 13 : 10],
        iconAnchor: expanded ? [0, 0] : [isTarget ? 6.5 : 5, isTarget ? 6.5 : 5]
      });
      const marker = L.marker([d.lat, d.lng], { icon, interactive: expanded }).addTo(miniMap);
      if (expanded) {
        marker.on("click", (ev) => {
          L.DomEvent.stopPropagation(ev);
          selectRadarDrop(d.id);
        });
      }
      miniDropLayers.set(d.id, marker);
    });
    renderRadarDropStrip();
  }

  function updateMinimap(fitOnExpand = false) {
    if (!miniMap) return;
    const pos = position();
    const expanded = $("tacticalMinimap")?.classList.contains("expanded");
    if (miniProxCircle) miniProxCircle.setLatLng([pos.lat, pos.lng]);
    if (miniPlayerMarker) miniPlayerMarker.setLatLng([pos.lat, pos.lng]);

    if (!expanded) {
      miniMap.setView([pos.lat, pos.lng], 18, { animate: false });
    } else if (fitOnExpand) {
      const list = visibleDrops();
      const pts = [[pos.lat, pos.lng], ...list.filter((d) => distanceMeters(pos, d) < 5000).map((d) => [d.lat, d.lng])];
      if (pts.length > 1) {
        miniMap.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 17, animate: false });
      } else {
        miniMap.setView([pos.lat, pos.lng], 17, { animate: false });
      }
    }

    const target = getHuntTarget();
    const distEl = $("miniTargetDist");
    if (!distEl) return;
    if (!target) {
      distEl.textContent = "CLEAR";
      distEl.classList.remove("ready");
      return;
    }
    const dist = distanceMeters(pos, { lat: target.lat, lng: target.lng });
    const inRange = dist <= GEOFENCE_METERS;
    distEl.textContent = inRange ? `≤ ${GEOFENCE_METERS}M` : fmtDistance(dist);
    distEl.classList.toggle("ready", inRange);
    if (expanded) renderRadarDropStrip();
  }

  function collapseMinimap() {
    const mm = $("tacticalMinimap");
    if (!mm || !mm.classList.contains("expanded")) return;
    mm.classList.remove("expanded");
    $("radarBackdrop")?.classList.add("hidden");
    $("radarDropStrip")?.classList.add("hidden");
    $("miniExpandBtn").textContent = "⤢";
    $("radarCountBadge").textContent = "";
    if (miniMap) {
      miniMap.dragging.disable();
      miniMap.touchZoom.disable();
      setTimeout(() => {
        miniMap.invalidateSize();
        renderMiniDrops();
        updateMinimap();
        updateHeadingUI();
      }, 240);
    }
  }

  function expandMinimap() {
    const mm = $("tacticalMinimap");
    if (!mm) return;
    mm.classList.add("expanded");
    $("radarBackdrop")?.classList.remove("hidden");
    $("radarDropStrip")?.classList.remove("hidden");
    $("miniExpandBtn").textContent = "✕";
    if (miniMap) {
      miniMap.dragging.enable();
      miniMap.touchZoom.enable();
      setTimeout(() => {
        miniMap.invalidateSize();
        renderMiniDrops();
        updateMinimap(true);
        updateHeadingUI();
      }, 240);
    }
  }

  function toggleMinimapExpand(e) {
    if (e) e.stopPropagation();
    const mm = $("tacticalMinimap");
    if (!mm) return;
    const isExpanded = mm.classList.contains("expanded");
    const clickedCloseBtn = e?.target?.closest("#miniExpandBtn");
    if (isExpanded) {
      if (clickedCloseBtn || e?.target?.id === "radarBackdrop") collapseMinimap();
      return;
    }
    expandMinimap();
  }

  function updatePlayerPosition(pan = true) {
    if (!currentPosition) return;
    if (lastGpsFix) {
      const moved = distanceMeters(lastGpsFix, currentPosition);
      if (moved >= 1.5) {
        if (!hasCompassHeading) {
          userHeadingDeg = bearingDegrees(lastGpsFix, currentPosition);
        }
        lastGpsFix = { ...currentPosition };
      }
    } else {
      lastGpsFix = { ...currentPosition };
    }

    const ll = [currentPosition.lat, currentPosition.lng];
    if (playerMarker) playerMarker.setLatLng(ll);
    if (playerCircle) playerCircle.setLatLng(ll);
    $("coordReadout").textContent = `${currentPosition.lat.toFixed(5)} / ${currentPosition.lng.toFixed(5)}`;
    const activeCount = visibleDrops().length;
    $("nearbyText").textContent = `${activeCount} SIGNAL${activeCount === 1 ? "" : "S"} IN THE FIELD`;
    if (pan && map) map.panTo(ll, { animate: true, duration: 0.5 });
    updateMinimap();
    updateHeadingUI();
    refreshActivePin();
    if (!$("arScreen").classList.contains("hidden")) updateARHuntHUD();
  }

  function startLocation() {
    if (state.demoMode) {
      const pt = demoPath[state.demoIndex % demoPath.length];
      currentPosition = { lat: pt[0], lng: pt[1] };
      updatePlayerPosition(false);
      return;
    }
    if (!navigator.geolocation) {
      toast("GPS NOT AVAILABLE IN BROWSER — DEMO WALK ENABLED", "error");
      enableDemo();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        currentPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        updatePlayerPosition(false);
        map?.setView([currentPosition.lat, currentPosition.lng], 17);
        watchLocation();
      },
      (err) => {
        const msg = err?.code === 1
          ? "GPS PERMISSION DENIED — DEMO WALK ENABLED"
          : !window.isSecureContext
            ? "GPS REQUIRES HTTPS — DEMO WALK ENABLED"
            : "GPS SIGNAL UNAVAILABLE — DEMO WALK ENABLED";
        toast(msg, "error");
        enableDemo();
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  }

  function watchLocation() {
    if (!navigator.geolocation) return;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (state.demoMode) return;
        currentPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        updatePlayerPosition(false);
      },
      () => { /* quiet fallback on intermittent watch timeout */ },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  }

  function enableDemo() {
    Store.patch({ demoMode: true });
    state = Store.get();
    const pt = demoPath[state.demoIndex % demoPath.length];
    currentPosition = { lat: pt[0], lng: pt[1] };
    updatePlayerPosition(true);
    updateSyncUI();
  }

  function toggleDemo() {
    if (!state.demoMode) {
      if (watchId !== null) { navigator.geolocation?.clearWatch(watchId); watchId = null; }
      enableDemo();
      toast("DEMO WALK ON · TAP MAP TO TELEPORT OR » TO STEP");
    } else {
      Store.patch({ demoMode: false });
      state = Store.get();
      updateSyncUI();
      toast("SWITCHING TO LIVE GPS...");
      startLocation();
    }
  }

  function moveDemo() {
    if (!state.demoMode) return;
    state.demoIndex = (state.demoIndex + 1) % demoPath.length;
    Store.patch({ demoIndex: state.demoIndex });
    currentPosition = { lat: demoPath[state.demoIndex][0], lng: demoPath[state.demoIndex][1] };
    updatePlayerPosition(true);
    toast("DEMO WALK · POSITION ADVANCED");
  }

  // =========================================================================
  // DROPS, VISIBILITY & SUPABASE SYNC
  // =========================================================================
  function isExpired(d) { return d.expiresAt && d.expiresAt <= Date.now(); }

  function visibleDrops() {
    const myTag = state.user?.tag?.toLowerCase() || "";
    return state.drops.filter((d) => {
      if (isExpired(d)) return false;
      if (d.isPublic) return true;
      if (d.owner) return true;
      if (myTag && d.senderTag?.toLowerCase() === myTag) return true;
      if (myTag && Array.isArray(d.recipientTags) && d.recipientTags.some((t) => t.toLowerCase() === myTag)) return true;
      return false;
    });
  }

  function dropColor(d) {
    if (d.unlockAt) return COLORS.capsule;
    if (d.isPublic) return COLORS.public;
    if (d.mystery) return COLORS.mystery;
    return COLORS.friend;
  }

  function renderDrops() {
    if (!map) return;
    dropLayers.forEach((layer) => map.removeLayer(layer));
    dropLayers.clear();
    const list = visibleDrops();
    list.forEach((d) => {
      const color = dropColor(d);
      const icon = L.divIcon({
        className: "",
        html: `<div class="ghostpin-marker" style="--pin:${color}"><span class="pin-core"></span></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      });
      const marker = L.marker([d.lat, d.lng], { icon }).addTo(map);
      marker.on("click", () => openDrop(d.id));
      const ring = L.circle([d.lat, d.lng], {
        radius: GEOFENCE_METERS, color, weight: 1, opacity: 0.34, fillColor: color, fillOpacity: 0.035, interactive: false
      }).addTo(map);
      dropLayers.set(d.id, L.layerGroup([marker, ring]).addTo(map));
    });
    $("nearbyText").textContent = `${list.length} SIGNAL${list.length === 1 ? "" : "S"} IN THE FIELD`;
    renderMiniDrops();
    updateMinimap();
  }

  function normalizeSupabaseDrop(row) {
    const myTag = state.user?.tag?.toLowerCase() || "";
    const unlockedSet = new Set(state.unlocked || []);
    return {
      id: row.id,
      mediaType: row.media_type || "text",
      title: row.unlock_date ? "TIME CAPSULE" : `${(row.media_type || "text").toUpperCase()} DROP`,
      content: row.text_content || "",
      mediaUrl: row.media_url || "",
      caption: row.caption || "",
      lat: Number(row.lat),
      lng: Number(row.lng),
      createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
      expiresAt: row.expiry_at ? new Date(row.expiry_at).getTime() : Date.now() + 7200000,
      unlockAt: row.unlock_date ? new Date(row.unlock_date).getTime() : null,
      recipientTags: Array.isArray(row.recipient_tags) ? row.recipient_tags : [],
      isPublic: Boolean(row.is_public),
      mystery: Boolean(row.is_anonymous),
      clue: row.clue || "",
      senderName: row.sender_name || "Ghost",
      senderTag: row.sender_tag || "@ghost",
      senderColor: row.sender_color || "#00f5d4",
      unlocked: unlockedSet.has(row.id),
      owner: Boolean(myTag && row.sender_tag?.toLowerCase() === myTag),
      fromSupabase: true
    };
  }

  async function syncUserToSupabase(user) {
    if (!isLiveSupabase() || !user) return;
    try {
      const { error } = await sb.from("users").upsert(
        { tag: user.tag, display_name: user.name, avatar_color: user.color, last_seen: new Date().toISOString() },
        { onConflict: "tag" }
      );
      if (error) console.warn("Supabase user upsert warning:", error.message);
    } catch (err) {
      console.warn("Supabase user sync error:", err);
    }
  }

  async function loadSupabaseState() {
    if (!isLiveSupabase() || !state.user) return;
    try {
      // 1. Load unlocked scores for this user
      const { data: scoreRows } = await sb
        .from("turf_scores")
        .select("drop_id, points")
        .eq("user_tag", state.user.tag);

      const unlockedIds = (scoreRows || []).map((r) => r.drop_id);
      const totalCrowns = (scoreRows || []).reduce((acc, r) => acc + (r.points || 1), 0);

      // 2. Load friends
      const { data: friendLinks } = await sb
        .from("friends")
        .select("friend_tag")
        .eq("user_tag", state.user.tag);

      const friendTags = (friendLinks || []).map((f) => f.friend_tag);
      let loadedFriends = [];
      if (friendTags.length) {
        const { data: userRows } = await sb.from("users").select("tag, display_name, avatar_color").in("tag", friendTags);
        const byTag = new Map((userRows || []).map((u) => [u.tag.toLowerCase(), u]));
        loadedFriends = friendTags.map((tag) => {
          const match = byTag.get(tag.toLowerCase());
          return {
            id: `sb_${tag}`,
            name: match?.display_name || tag.replace(/^@/, "").split("#")[0] || "Player",
            tag,
            color: match?.avatar_color || "#00f5d4",
            online: Boolean(match)
          };
        });
      }

      // 3. Load active drops (select metadata columns; secret content unlocked via RPC)
      const { data: dropRows, error: dropErr } = await sb
        .from("drops")
        .select("id, sender_tag, sender_name, sender_color, media_type, is_anonymous, clue, expiry_at, unlock_date, lat, lng, is_public, recipient_tags, created_at")
        .gt("expiry_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(200);

      if (dropErr) {
        toast("SUPABASE FETCH ERROR · USING CACHED DROPS", "error");
        return;
      }

      Store.patch({
        unlocked: unlockedIds,
        crowns: totalCrowns,
        friends: loadedFriends
      });
      state = Store.get();
      const normalized = (dropRows || []).map(normalizeSupabaseDrop);
      Store.patch({ drops: normalized });
      state = Store.get();

      renderFriends();
      renderDrops();
      syncIdentity();
    } catch (err) {
      console.warn("loadSupabaseState failed:", err);
      toast("OFFLINE OR SUPABASE UNREACHABLE · CACHED VIEW", "error");
    }
  }

  function subscribeRealtime() {
    if (!isLiveSupabase() || realtimeChannel) return;
    try {
      realtimeChannel = sb
        .channel("ghostpin-drops-live")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "drops" }, (payload) => {
          const d = normalizeSupabaseDrop(payload.new);
          if (isExpired(d)) return;
          Store.update((s) => {
            if (!s.drops.some((x) => x.id === d.id)) s.drops.unshift(d);
          });
          state = Store.get();
          renderDrops();
          syncIdentity();
          if (!d.owner) toast(`NEW ${d.mediaType.toUpperCase()} SIGNAL NEARBY`);
        })
        .on("postgres_changes", { event: "DELETE", schema: "public", table: "drops" }, (payload) => {
          const oldId = payload.old?.id;
          if (!oldId) return;
          Store.update((s) => { s.drops = s.drops.filter((x) => x.id !== oldId); });
          state = Store.get();
          renderDrops();
        })
        .subscribe();
    } catch (err) {
      console.warn("Realtime subscription error:", err);
    }
  }

  // =========================================================================
  // PIN DETAILS MODAL
  // =========================================================================
  function openDrop(id) {
    activeDrop = state.drops.find((d) => d.id === id);
    if (!activeDrop) return;
    updatePinCard();
    openModal("pinModal");
  }

  function updatePinCard() {
    if (!activeDrop) return;
    const d = activeDrop;
    const dist = distanceMeters(position(), { lat: d.lat, lng: d.lng });
    const timeLocked = Boolean(d.unlockAt && d.unlockAt > Date.now());
    const outOfRange = dist > GEOFENCE_METERS;
    const locked = outOfRange || timeLocked;
    const color = dropColor(d);

    const mediaLabel = d.mediaType === "photo" ? "PHOTO SNAP" : d.mediaType === "video" ? "VIDEO SNAP" : d.mediaType === "voice" ? "VOICE DROP" : "TEXT DROP";
    $("pinTypeBadge").textContent = d.unlockAt ? `CAPSULE · ${mediaLabel}` : d.mystery ? `MYSTERY · ${mediaLabel}` : d.isPublic ? `PUBLIC · ${mediaLabel}` : `FRIEND · ${mediaLabel}`;
    $("pinTypeBadge").style.color = color;
    $("pinTypeBadge").style.borderColor = color;
    $("pinMeta").textContent = `FIELD SIGNAL · ${new Date(d.createdAt).toLocaleString()}`;
    $("pinTitle").innerHTML = d.mystery ? "UNKNOWN <em>SIGNAL.</em>" : d.unlockAt ? "A MESSAGE <em>FROM TIME.</em>" : "A SECRET <em>WAITS.</em>";
    $("pinMiniOrb").style.color = color;
    $("pinMiniOrb").style.borderColor = color;

    $("lockedMessage").classList.toggle("hidden", !locked);
    $("unlockedReady").classList.toggle("hidden", locked);

    if (timeLocked) {
      $("distanceText").textContent = `TIME LOCK ACTIVE · ${timeLeft(d.unlockAt)} REMAINING`;
    } else if (outOfRange) {
      $("distanceText").textContent = `${fmtDistance(dist)} away — move within ${GEOFENCE_METERS}m to unlock.`;
    }
    $("readySubtitle").textContent = d.unlocked
      ? "Already claimed — open AR to view this drop again."
      : `Within ${GEOFENCE_METERS}m! Open AR camera to decrypt & reveal.`;
    $("distanceProgress").style.width = `${Math.max(4, Math.min(100, 100 - ((dist - GEOFENCE_METERS) / 45) * 100))}%`;
    $("pinExpiry").textContent = d.expiresAt ? `EXPIRES IN ${timeLeft(d.expiresAt)}` : "NO EXPIRY";
  }

  function refreshActivePin() {
    if (activeDrop && !$("pinModal").classList.contains("hidden")) updatePinCard();
  }

  // =========================================================================
  // FRIENDS & ?add=TAG INVITE LINK
  // =========================================================================
  function friendMarkup(f, checkbox = false) {
    return `<div class="${checkbox ? "recipient-row" : "friend-row"}">
      <span class="friend-avatar" style="background:${escapeHTML(f.color)}">${escapeHTML((f.name || "F")[0].toUpperCase())}</span>
      <div class="friend-info"><b>${escapeHTML(f.name)}</b><small>${escapeHTML(f.tag)}</small></div>
      ${checkbox ? `<input type="checkbox" class="recipient-check" value="${escapeHTML(f.tag)}" aria-label="Select ${escapeHTML(f.name)}">` : `<span class="friend-state">${f.online ? "● ONLINE" : "○ LINKED"}</span>`}
    </div>`;
  }

  function renderFriends() {
    $("friendList").innerHTML = state.friends.length
      ? state.friends.map((f) => friendMarkup(f)).join("")
      : '<p class="fine-print" style="text-align:center;padding:14px 0;">NO FRIENDS LINKED YET · SHARE YOUR INVITE LINK ABOVE</p>';
    $("friendCount").textContent = `${String(state.friends.length).padStart(2, "0")} CONNECTED`;
    $("recipientList").innerHTML = state.friends.length
      ? state.friends.map((f) => friendMarkup(f, true)).join("")
      : '<p class="fine-print" style="padding:8px 0;">NO FRIENDS YET — TOGGLE PUBLIC TURF BELOW OR ADD FRIENDS FIRST.</p>';
  }

  async function addFriendByTag(rawInput, { fromInvite = false } = {}) {
    const tag = normalizeTag(rawInput);
    if (!tag || tag.length < 3) {
      if (!fromInvite) toast("ENTER A VALID @TAG", "error");
      return;
    }
    if (state.user && tag.toLowerCase() === state.user.tag.toLowerCase()) {
      if (!fromInvite) toast("THAT'S YOUR OWN TAG", "error");
      return;
    }
    const exists = state.friends.some((f) => f.tag.toLowerCase() === tag.toLowerCase());
    if (exists) {
      if (!fromInvite) toast("ALREADY IN YOUR CREW");
      return;
    }

    let resolved = isLiveSupabase()
      ? null
      : (demoFriends.find((f) => f.tag.toLowerCase() === tag.toLowerCase()) || null);

    if (isLiveSupabase() && state.user) {
      try {
        const { data: userMatch } = await sb
          .from("users")
          .select("tag, display_name, avatar_color")
          .ilike("tag", tag)
          .maybeSingle();

        const targetTag = userMatch?.tag || tag;
        if (userMatch) {
          resolved = { id: `sb_${targetTag}`, name: userMatch.display_name, tag: targetTag, color: userMatch.avatar_color || "#00f5d4", online: true };
        }
        await sb.from("friends").upsert({ user_tag: state.user.tag, friend_tag: targetTag }, { onConflict: "user_tag,friend_tag" });
      } catch (err) {
        console.warn("Supabase friend add warning:", err);
      }
    }

    const friendObj = resolved || {
      id: `f_${tagBase(tag)}_${Date.now()}`,
      name: tag.replace(/^@/, "").split("#")[0].slice(0, 18) || "Player",
      tag,
      color: "#9b5de5",
      online: false
    };

    Store.update((d) => { d.friends.push(friendObj); });
    state = Store.get();
    renderFriends();
    $("friendSearch").value = "";
    toast(`${friendObj.name.toUpperCase()} ADDED TO YOUR CREW`);
  }

  function handleInviteParam() {
    const tag = new URLSearchParams(location.search).get("add");
    if (!tag) return;
    // Clean URL immediately so reloads don't re-trigger
    try { history.replaceState({}, "", location.pathname); } catch { /* ignore */ }
    if (!state.user) {
      pendingInviteTag = tag;
      return;
    }
    setTimeout(() => addFriendByTag(tag, { fromInvite: true }), 450);
  }

  // =========================================================================
  // CREATE DROP SHEET & SNAPCHAT-STYLE MEDIA CAPTURE / COMPRESSION
  // =========================================================================
  function stopStream(stream) {
    if (!stream) return;
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  }

  function stopAllCreateStreams() {
    if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
    if (videoTimer) { clearInterval(videoTimer); videoTimer = null; }
    if (voiceRecorder && voiceRecorder.state !== "inactive") { try { voiceRecorder.stop(); } catch {} }
    if (videoRecorder && videoRecorder.state !== "inactive") { try { videoRecorder.stop(); } catch {} }
    stopStream(micStream); micStream = null;
    stopStream(photoStream); photoStream = null;
    stopStream(videoStream); videoStream = null;
    $("photoCamVideo").srcObject = null;
    $("videoCamVideo").srcObject = null;
  }

  function openCreate() {
    if (!state.user) { showOnboarding(); return; }
    resetCreateForm();
    openModal("createSheet");
  }

  function resetCreateForm() {
    stopAllCreateStreams();
    selectedType = "text";
    selectedExpiry = "2h";

    // Clear media blobs & URLs
    voiceBlob = null; if (voicePreviewUrl) { URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = null; }
    photoBlob = null; if (photoPreviewUrl) { URL.revokeObjectURL(photoPreviewUrl); photoPreviewUrl = null; }
    videoBlob = null; if (videoPreviewUrl) { URL.revokeObjectURL(videoPreviewUrl); videoPreviewUrl = null; }
    videoDurationSec = 0;

    document.querySelectorAll(".type-card").forEach((b) => b.classList.toggle("selected", b.dataset.type === "text"));
    document.querySelectorAll(".expiry-option").forEach((b) => b.classList.toggle("selected", b.dataset.expiry === "2h"));

    $("dropText").value = "";
    $("charCount").textContent = "0";
    $("photoCaption").value = "";
    $("videoCaption").value = "";
    $("photoUploadInput").value = "";
    $("videoUploadInput").value = "";
    $("mysteryToggle").checked = false;
    $("mysteryClue").value = "";
    $("publicToggle").checked = false;

    $("createStepOne").classList.remove("hidden");
    $("createStepTwo").classList.add("hidden");
    $("stepDot1").classList.add("active");
    $("stepDot2").classList.remove("active");

    $("textContentGroup").classList.remove("hidden");
    $("voiceContentGroup").classList.add("hidden");
    $("photoContentGroup").classList.add("hidden");
    $("videoContentGroup").classList.add("hidden");
    $("clueGroup").classList.add("hidden");
    $("capsuleDateGroup").classList.add("hidden");
    $("capsuleDate").min = localDateTimeMin();

    resetVoiceUI();
    resetPhotoUI();
    resetVideoUI();
  }

  function selectType(type) {
    stopAllCreateStreams();
    selectedType = type;
    document.querySelectorAll(".type-card").forEach((b) => b.classList.toggle("selected", b.dataset.type === type));
    $("textContentGroup").classList.toggle("hidden", type !== "text");
    $("voiceContentGroup").classList.toggle("hidden", type !== "voice");
    $("photoContentGroup").classList.toggle("hidden", type !== "photo");
    $("videoContentGroup").classList.toggle("hidden", type !== "video");
  }

  // --- VOICE RECORDER (up to 15s) ---
  function pickSupportedMime(candidates) {
    if (!window.MediaRecorder?.isTypeSupported) return "";
    return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";
  }

  function resetVoiceUI() {
    $("voiceOrb").classList.remove("recording");
    $("waveform").classList.remove("active");
    $("voicePreview").classList.add("hidden");
    $("voicePreview").removeAttribute("src");
    $("rerecordButton").classList.add("hidden");
    $("recordButton").classList.remove("hidden");
    $("stopRecordButton").classList.add("hidden");
    $("voiceState").textContent = "VOICE CHANNEL READY";
    $("recordTime").innerHTML = '00:00 <small>/ 00:15</small>';
  }

  async function startVoiceRecording() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast("VOICE RECORDING NOT SUPPORTED IN THIS BROWSER", "error");
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickSupportedMime(["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]);
      voiceRecorder = mime ? new MediaRecorder(micStream, { mimeType: mime }) : new MediaRecorder(micStream);
      audioChunks = [];
      voiceRecorder.ondataavailable = (e) => { if (e.data?.size) audioChunks.push(e.data); };
      voiceRecorder.onstop = () => {
        const finalType = voiceRecorder?.mimeType || mime || "audio/webm";
        voiceBlob = new Blob(audioChunks, { type: finalType });
        if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
        voicePreviewUrl = URL.createObjectURL(voiceBlob);
        $("voicePreview").src = voicePreviewUrl;
        $("voicePreview").classList.remove("hidden");
        $("rerecordButton").classList.remove("hidden");
        $("recordButton").classList.add("hidden");
        $("voiceState").textContent = `PREVIEW READY · ${fmtBytes(voiceBlob.size)}`;
        stopStream(micStream);
        micStream = null;
      };
      voiceRecorder.start();
      voiceSeconds = 0;
      $("voiceState").textContent = "RECORDING LIVE · MAX 15 SEC";
      $("voiceOrb").classList.add("recording");
      $("waveform").classList.add("active");
      $("recordButton").classList.add("hidden");
      $("stopRecordButton").classList.remove("hidden");
      voiceTimer = setInterval(() => {
        voiceSeconds++;
        $("recordTime").innerHTML = `00:${String(voiceSeconds).padStart(2, "0")} <small>/ 00:15</small>`;
        if (voiceSeconds >= VOICE_MAX_SECONDS) stopVoiceRecording();
      }, 1000);
    } catch (err) {
      toast(
        err?.name === "NotAllowedError"
          ? "MICROPHONE PERMISSION DENIED"
          : !window.isSecureContext
            ? "MIC REQUIRES HTTPS CONNECTION"
            : "MICROPHONE UNAVAILABLE",
        "error"
      );
    }
  }

  function stopVoiceRecording() {
    if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
    if (voiceRecorder && voiceRecorder.state !== "inactive") {
      try { voiceRecorder.stop(); } catch { /* ignore */ }
    }
    $("voiceOrb").classList.remove("recording");
    $("waveform").classList.remove("active");
    $("stopRecordButton").classList.add("hidden");
  }

  // --- PHOTO SNAP (Camera or Gallery + Canvas < 500 KB Compression) ---
  function resetPhotoUI() {
    stopStream(photoStream); photoStream = null;
    $("photoCamVideo").srcObject = null;
    $("photoPicker").classList.remove("hidden");
    $("photoCamStage").classList.add("hidden");
    $("photoPreviewStage").classList.add("hidden");
    $("photoPreviewImg").removeAttribute("src");
  }

  async function openPhotoCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("CAMERA UNAVAILABLE · USE GALLERY UPLOAD INSTEAD", "error");
      return;
    }
    stopStream(photoStream);
    try {
      photoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: photoFacing }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
      $("photoCamVideo").srcObject = photoStream;
      await $("photoCamVideo").play().catch(() => {});
      $("photoPicker").classList.add("hidden");
      $("photoPreviewStage").classList.add("hidden");
      $("photoCamStage").classList.remove("hidden");
    } catch (err) {
      toast(
        err?.name === "NotAllowedError"
          ? "CAMERA PERMISSION DENIED · TRY GALLERY UPLOAD"
          : "NO CAMERA FOUND · TRY GALLERY UPLOAD",
        "error"
      );
    }
  }

  async function compressCanvasToUnder500KB(drawFn, srcW, srcH) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const maxDim = 1280;
    let scale = Math.min(1, maxDim / Math.max(srcW || 1, srcH || 1));

    const toBlobPromise = (mime, quality) => new Promise((res) => canvas.toBlob((b) => res(b), mime, quality));

    // Detect real WebP support (some Safari versions silently output PNG for image/webp)
    canvas.width = 2; canvas.height = 2;
    const probe = await toBlobPromise("image/webp", 0.8);
    const preferredMime = probe && probe.type === "image/webp" ? "image/webp" : "image/jpeg";

    for (let pass = 0; pass < 4; pass++) {
      const w = Math.max(160, Math.round(srcW * scale));
      const h = Math.max(160, Math.round(srcH * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      drawFn(ctx, w, h);

      for (const q of [0.84, 0.72, 0.58, 0.44, 0.32]) {
        const blob = await toBlobPromise(preferredMime, q);
        if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
      }
      scale *= 0.72;
    }
    // Last-resort guaranteed small JPEG
    return await toBlobPromise("image/jpeg", 0.28);
  }

  async function capturePhotoFromCamera() {
    const vid = $("photoCamVideo");
    const w = vid.videoWidth || 960;
    const h = vid.videoHeight || 720;
    try {
      const blob = await compressCanvasToUnder500KB((ctx, cw, ch) => {
        ctx.drawImage(vid, 0, 0, cw, ch);
      }, w, h);
      if (!blob) { toast("FAILED TO CAPTURE PHOTO", "error"); return; }
      stopStream(photoStream); photoStream = null;
      vid.srcObject = null;
      setPhotoResult(blob);
    } catch {
      toast("PHOTO COMPRESSION FAILED", "error");
    }
  }

  async function handlePhotoUpload(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast("PLEASE SELECT AN IMAGE FILE", "error");
      return;
    }
    const tempUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = tempUrl;
      });
      const blob = await compressCanvasToUnder500KB((ctx, cw, ch) => {
        ctx.drawImage(img, 0, 0, cw, ch);
      }, img.naturalWidth || img.width, img.naturalHeight || img.height);
      if (!blob) { toast("COULD NOT PROCESS IMAGE", "error"); return; }
      setPhotoResult(blob);
    } catch {
      toast("INVALID OR UNSUPPORTED IMAGE FILE", "error");
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  function setPhotoResult(blob) {
    photoBlob = blob;
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    photoPreviewUrl = URL.createObjectURL(blob);
    $("photoPreviewImg").src = photoPreviewUrl;
    const extLabel = (blob.type.split("/")[1] || "jpg").toUpperCase();
    $("photoSizeBadge").textContent = `${fmtBytes(blob.size)} · ${extLabel}`;
    $("photoPicker").classList.add("hidden");
    $("photoCamStage").classList.add("hidden");
    $("photoPreviewStage").classList.remove("hidden");
  }

  // --- VIDEO SNAP (Camera up to 10s OR Gallery <= 10s / 5MB) ---
  function resetVideoUI() {
    if (videoTimer) { clearInterval(videoTimer); videoTimer = null; }
    stopStream(videoStream); videoStream = null;
    $("videoCamVideo").srcObject = null;
    $("videoPicker").classList.remove("hidden");
    $("videoCamStage").classList.add("hidden");
    $("videoPreviewStage").classList.add("hidden");
    $("videoRecTimer").textContent = "00:00 / 00:10";
    $("videoRecTimer").classList.remove("recording");
    $("videoRecToggleBtn").classList.remove("recording");
    $("videoPreviewPlayer").pause();
    $("videoPreviewPlayer").removeAttribute("src");
  }

  async function openVideoCamera() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast("VIDEO RECORDING NOT SUPPORTED · USE GALLERY UPLOAD", "error");
      return;
    }
    stopStream(videoStream);
    try {
      try {
        videoStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: videoFacing }, width: { ideal: 720 }, height: { ideal: 1280 } },
          audio: true
        });
      } catch {
        // Retry video-only if mic permission is blocked
        videoStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: videoFacing }, width: { ideal: 720 }, height: { ideal: 1280 } },
          audio: false
        });
        toast("MIC BLOCKED · RECORDING VIDEO WITHOUT AUDIO");
      }
      $("videoCamVideo").srcObject = videoStream;
      await $("videoCamVideo").play().catch(() => {});
      $("videoPicker").classList.add("hidden");
      $("videoPreviewStage").classList.add("hidden");
      $("videoCamStage").classList.remove("hidden");
      $("videoRecTimer").textContent = "00:00 / 00:10";
    } catch (err) {
      toast(
        err?.name === "NotAllowedError"
          ? "CAMERA PERMISSION DENIED · TRY GALLERY UPLOAD"
          : "NO CAMERA FOUND · TRY GALLERY UPLOAD",
        "error"
      );
    }
  }

  function toggleVideoRecord() {
    if (videoRecorder && videoRecorder.state === "recording") {
      stopVideoRecord();
      return;
    }
    if (!videoStream) return;
    const mime = pickSupportedMime([
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm"
    ]);
    try {
      const opts = mime
        ? { mimeType: mime, videoBitsPerSecond: 1800000 }
        : { videoBitsPerSecond: 1800000 };
      videoRecorder = new MediaRecorder(videoStream, opts);
    } catch {
      videoRecorder = new MediaRecorder(videoStream);
    }
    videoChunks = [];
    videoRecorder.ondataavailable = (e) => { if (e.data?.size) videoChunks.push(e.data); };
    videoRecorder.onstop = () => {
      const finalMime = videoRecorder?.mimeType || mime || "video/webm";
      const blob = new Blob(videoChunks, { type: finalMime });
      stopStream(videoStream); videoStream = null;
      $("videoCamVideo").srcObject = null;
      if (blob.size > VIDEO_MAX_BYTES) {
        toast(`VIDEO IS ${fmtBytes(blob.size)} (MAX 5 MB) · RECORD A SHORTER CLIP`, "error");
        resetVideoUI();
        return;
      }
      setVideoResult(blob, videoSeconds || 1);
    };

    videoRecorder.start(250);
    videoSeconds = 0;
    $("videoRecToggleBtn").classList.add("recording");
    $("videoRecTimer").classList.add("recording");
    $("videoRecTimer").textContent = "00:00 / 00:10";
    videoTimer = setInterval(() => {
      videoSeconds++;
      $("videoRecTimer").textContent = `00:${String(videoSeconds).padStart(2, "0")} / 00:10`;
      if (videoSeconds >= VIDEO_MAX_SECONDS) stopVideoRecord();
    }, 1000);
  }

  function stopVideoRecord() {
    if (videoTimer) { clearInterval(videoTimer); videoTimer = null; }
    $("videoRecToggleBtn").classList.remove("recording");
    $("videoRecTimer").classList.remove("recording");
    if (videoRecorder && videoRecorder.state === "recording") {
      try { videoRecorder.stop(); } catch { /* ignore */ }
    }
  }

  async function handleVideoUpload(file) {
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      toast("PLEASE SELECT A VIDEO FILE", "error");
      return;
    }
    if (file.size > VIDEO_MAX_BYTES) {
      toast(`VIDEO IS ${fmtBytes(file.size)} — MAX 5 MB ALLOWED`, "error");
      return;
    }
    const probeUrl = URL.createObjectURL(file);
    try {
      const duration = await new Promise((resolve, reject) => {
        const v = document.createElement("video");
        v.preload = "metadata";
        v.onloadedmetadata = () => resolve(v.duration);
        v.onerror = () => reject(new Error("Unsupported video"));
        v.src = probeUrl;
      });
      if (Number.isFinite(duration) && duration > VIDEO_MAX_SECONDS + 0.6) {
        toast(`VIDEO IS ${Math.round(duration)}s — MAX 10 SECONDS ALLOWED`, "error");
        return;
      }
      setVideoResult(file, Math.round(duration || 0));
    } catch {
      toast("UNSUPPORTED VIDEO FORMAT", "error");
    } finally {
      URL.revokeObjectURL(probeUrl);
    }
  }

  function setVideoResult(blob, sec) {
    videoBlob = blob;
    videoDurationSec = sec || 0;
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    videoPreviewUrl = URL.createObjectURL(blob);
    const player = $("videoPreviewPlayer");
    player.src = videoPreviewUrl;
    player.muted = true;
    player.play().catch(() => {});
    $("videoSizeBadge").textContent = `${fmtBytes(blob.size)}${videoDurationSec ? ` · ${videoDurationSec}s` : ""}`;
    $("videoPicker").classList.add("hidden");
    $("videoCamStage").classList.add("hidden");
    $("videoPreviewStage").classList.remove("hidden");
  }

  // --- STEP 2 & DROP CREATION ---
  function toRecipients() {
    if (selectedType === "text" && !$("dropText").value.trim()) { toast("WRITE A MESSAGE BEFORE DROPPING", "error"); return; }
    if (selectedType === "voice" && !voiceBlob) { toast("RECORD A VOICE NOTE FIRST", "error"); return; }
    if (selectedType === "photo" && !photoBlob) { toast("SNAP OR UPLOAD A PHOTO FIRST", "error"); return; }
    if (selectedType === "video" && !videoBlob) { toast("RECORD OR UPLOAD A VIDEO FIRST", "error"); return; }
    if (selectedExpiry === "capsule") {
      const date = new Date($("capsuleDate").value).getTime();
      if (!date || date < Date.now() + 60000) { toast("CHOOSE A FUTURE UNLOCK DATE", "error"); return; }
    }
    stopAllCreateStreams();
    $("createStepOne").classList.add("hidden");
    $("createStepTwo").classList.remove("hidden");
    $("stepDot1").classList.remove("active");
    $("stepDot2").classList.add("active");
    $("dropLocationText").textContent = `${position().lat.toFixed(5)}, ${position().lng.toFixed(5)} · 30M RADIUS`;
    renderFriends();
    $("sendSummary").textContent = "0 FRIENDS SELECTED";
  }

  function mimeToExt(mime, fallback) {
    const mapExt = {
      "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png",
      "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/wav": "wav",
      "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov"
    };
    const base = String(mime || "").split(";")[0].trim().toLowerCase();
    return mapExt[base] || fallback;
  }

  async function createDrop() {
    const selectedTags = [...document.querySelectorAll(".recipient-check:checked")].map((el) => el.value);
    const isPublic = $("publicToggle").checked;
    if (!selectedTags.length && !isPublic) {
      toast("CHOOSE AT LEAST ONE FRIEND OR PUBLIC TURF", "error");
      return;
    }

    const btn = $("dropHereButton");
    btn.disabled = true;
    const origHTML = btn.innerHTML;
    btn.textContent = "DEPLOYING SIGNAL...";

    try {
      const now = Date.now();
      const unlockAt = selectedExpiry === "capsule" ? new Date($("capsuleDate").value).getTime() : null;
      const expiryMs = selectedExpiry === "2h"
        ? now + 7200000
        : selectedExpiry === "24h"
          ? now + 86400000
          : Math.max(now + 30 * 86400000, (unlockAt || now) + 7 * 86400000);
      const pos = position();
      const mystery = $("mysteryToggle").checked;
      const clue = $("mysteryClue").value.trim();
      const textContent = selectedType === "text" ? $("dropText").value.trim() : "";
      const caption = selectedType === "photo" ? $("photoCaption").value.trim() : selectedType === "video" ? $("videoCaption").value.trim() : "";
      const activeBlob = selectedType === "voice" ? voiceBlob : selectedType === "photo" ? photoBlob : selectedType === "video" ? videoBlob : null;

      let uploadedMediaUrl = "";

      if (isLiveSupabase()) {
        if (activeBlob) {
          const ext = mimeToExt(activeBlob.type, selectedType === "photo" ? "webp" : selectedType === "video" ? "webm" : "webm");
          const safeFolder = tagBase(state.user.tag);
          const filePath = `${selectedType}/${safeFolder}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
          const { error: upErr } = await sb.storage
            .from(MEDIA_BUCKET)
            .upload(filePath, activeBlob, { contentType: activeBlob.type.split(";")[0] || "application/octet-stream", upsert: false });

          if (upErr) {
            toast(`MEDIA UPLOAD FAILED: ${upErr.message}`, "error");
            return;
          }
          const { data: pubData } = sb.storage.from(MEDIA_BUCKET).getPublicUrl(filePath);
          uploadedMediaUrl = pubData?.publicUrl || "";
        }

        const insertPayload = {
          sender_tag: state.user.tag,
          sender_name: state.user.name,
          sender_color: state.user.color,
          media_type: selectedType,
          media_url: uploadedMediaUrl || null,
          caption: caption || null,
          text_content: textContent || null,
          is_anonymous: mystery,
          clue: clue || null,
          expiry_at: new Date(expiryMs).toISOString(),
          unlock_date: unlockAt ? new Date(unlockAt).toISOString() : null,
          lat: pos.lat,
          lng: pos.lng,
          is_public: isPublic,
          recipient_tags: selectedTags
        };

        const { data: inserted, error: insErr } = await sb.from("drops").insert(insertPayload).select().single();
        if (insErr) {
          toast(`DROP FAILED: ${insErr.message}`, "error");
          return;
        }
        const normalized = normalizeSupabaseDrop(inserted);
        normalized.content = textContent;
        normalized.mediaUrl = uploadedMediaUrl;
        normalized.caption = caption;
        Store.update((d) => {
          if (!d.drops.some((x) => x.id === normalized.id)) d.drops.unshift(normalized);
        });
      } else {
        // Local Sandbox fallback (persists media blobs in IndexedDB + Map)
        const dropId = uid();
        if (activeBlob) await LocalMediaDB.put(dropId, activeBlob);
        const drop = {
          id: dropId,
          mediaType: selectedType,
          title: unlockAt ? "TIME CAPSULE" : `${selectedType.toUpperCase()} DROP`,
          content: textContent,
          mediaUrl: activeBlob ? `local:${dropId}` : "",
          caption,
          lat: pos.lat,
          lng: pos.lng,
          createdAt: now,
          expiresAt: expiryMs,
          unlockAt,
          recipientTags: selectedTags,
          isPublic,
          mystery,
          clue,
          senderName: state.user.name,
          senderTag: state.user.tag,
          senderColor: state.user.color,
          unlocked: false,
          owner: true
        };
        Store.update((d) => { d.drops.unshift(drop); });
      }

      state = Store.get();
      closeModal("createSheet");
      renderDrops();
      syncIdentity();
      toast(`DROP DEPLOYED · ${GEOFENCE_METERS}M GEOFENCE ACTIVE`);
      if (map) map.setView([pos.lat, pos.lng], 18, { animate: true });
    } catch (err) {
      console.error("createDrop error:", err);
      toast("FAILED TO DEPLOY DROP", "error");
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHTML;
    }
  }

  // =========================================================================
  // AR SEEK / HUNT MODE & UNLOCK REVEALS (4–5m Proximity + Text/Voice/Photo/Video)
  // =========================================================================
  function openNearestHunt() {
    if (!state.user) { showOnboarding(); return; }
    const target = getHuntTarget();
    if (!target) {
      toast("NO ACTIVE SIGNALS NEARBY TO HUNT", "error");
      return;
    }
    activeDrop = target;
    openAR();
  }

  function cycleHuntTarget() {
    const list = visibleDrops();
    if (!list.length) return;
    const pos = position();
    const sorted = [...list].sort((a, b) => distanceMeters(pos, a) - distanceMeters(pos, b));
    const idx = sorted.findIndex((d) => d.id === activeDrop?.id);
    activeDrop = sorted[(idx + 1) % sorted.length];
    wasInRangeInAR = false;
    renderMiniDrops();
    updateMinimap();
    updateARHuntHUD();
    toast(`LOCKED ONTO ${activeDrop.mediaType.toUpperCase()} SIGNAL`);
  }

  function updateARHuntHUD() {
    const d = getHuntTarget();
    if (!d) {
      $("arStatusBadge").textContent = "NO SIGNAL";
      $("arStatusBadge").classList.remove("ready");
      $("arStatus").textContent = "NO ACTIVE DROPS IN FIELD";
      $("arDistanceReadout").textContent = "--m";
      $("arBearingLabel").textContent = "WAIT FOR NEW DROPS";
      return;
    }
    activeDrop = d;
    const pos = position();
    const dist = distanceMeters(pos, { lat: d.lat, lng: d.lng });
    const timeLocked = Boolean(d.unlockAt && d.unlockAt > Date.now());
    const inRange = dist <= GEOFENCE_METERS && !timeLocked;

    const typeLabel = d.unlockAt
      ? `CAPSULE · ${d.mediaType.toUpperCase()}`
      : d.mediaType === "photo" ? "PHOTO DROP" : d.mediaType === "video" ? "VIDEO DROP" : d.mediaType === "voice" ? "VOICE DROP" : "TEXT DROP";
    $("arTargetTypePill").textContent = typeLabel;
    $("arNextTargetBtn").classList.toggle("hidden", visibleDrops().length <= 1);
    $("arDemoStepBtn").classList.toggle("hidden", !state.demoMode);

    const targetBearing = bearingDegrees(pos, { lat: d.lat, lng: d.lng });
    const effectiveHeading = (userHeadingDeg + arTouchYawOffset + 360) % 360;
    const rel = angleDelta(targetBearing, effectiveHeading);
    const aligned = Math.abs(rel) <= 22;

    // Spatial horizontal/vertical positioning across the live camera stream
    const maxShiftX = Math.min(148, window.innerWidth * 0.39);
    const clampedRel = Math.max(-38, Math.min(38, rel));
    const shiftX = (clampedRel / 38) * maxShiftX;
    const effectivePitch = Math.max(15, Math.min(115, arPitchDeg + arTouchPitchOffset));
    const shiftY = Math.max(-96, Math.min(96, (65 - effectivePitch) * 2.1));

    const spatialEl = $("arSpatialTarget");
    if (spatialEl) {
      spatialEl.style.transform = `translate(calc(-50% + ${shiftX.toFixed(1)}px), calc(-50% + ${shiftY.toFixed(1)}px))`;
      spatialEl.classList.toggle("unlocked", inRange);
    }
    $("arOrbTypeTag").textContent = `${dropIconGlyph(d)} ${dropTypeShort(d)}`;
    $("arOrbDistTag").textContent = inRange ? `≤ ${GEOFENCE_METERS}M · TAP` : `${fmtDistance(dist)} away`;

    const edgeHint = $("arEdgeHint");
    if (edgeHint) {
      if (Math.abs(rel) > 36) {
        edgeHint.classList.remove("hidden", "left", "right");
        edgeHint.classList.add(rel > 0 ? "right" : "left");
        edgeHint.textContent = rel > 0 ? `${Math.round(rel)}° ▶` : `◀ ${Math.round(-rel)}°`;
      } else {
        edgeHint.classList.add("hidden");
      }
    }

    $("arBearingArrow").style.transform = `rotate(${rel}deg)`;
    $("arBearingRing").classList.toggle("aligned", aligned || inRange);
    $("arCrosshair").classList.toggle("aligned", aligned || inRange);
    $("arAlignBadge").classList.toggle("aligned", aligned || inRange);
    $("arAlignBadge").textContent = inRange ? "PROXIMITY LOCK" : aligned ? "SIGNAL ALIGNED" : rel > 0 ? "TURN RIGHT" : "TURN LEFT";

    $("arDistanceReadout").textContent = dist < 10 ? `${dist.toFixed(1)}m` : `${Math.round(dist)}m`;
    $("arBearingLabel").textContent = `BEARING ${Math.round(targetBearing)}° ${cardinalDir(targetBearing)} · ${
      aligned ? "STRAIGHT AHEAD" : Math.abs(rel) > 135 ? "BEHIND YOU" : rel > 0 ? `${Math.round(rel)}° RIGHT` : `${Math.round(-rel)}° LEFT`
    }`;
    $("arProxFill").style.width = `${Math.max(4, Math.min(100, 100 - ((dist - GEOFENCE_METERS) / 45) * 100))}%`;

    const orb = $("arOrb");
    const badge = $("arStatusBadge");
    if (inRange) {
      if (!wasInRangeInAR) {
        wasInRangeInAR = true;
        navigator.vibrate?.(60);
      }
      badge.textContent = `IN RANGE ≤ ${GEOFENCE_METERS}M`;
      badge.classList.add("ready");
      $("arStatus").textContent = "SIGNAL LOCKED ON · READY TO REVEAL";
      orb.classList.remove("locked");
      orb.classList.add("unlocked");
      orb.querySelector("span").textContent = "✳";
      $("arInstructions").innerHTML = `IN RANGE (<b>${dist.toFixed(1)}m</b>) · TAP ORB TO REVEAL`;
      $("arBottomSub").textContent = "TAP THE ORB TO DECRYPT & REVEAL";
    } else {
      wasInRangeInAR = false;
      badge.classList.remove("ready");
      orb.classList.add("locked");
      orb.classList.remove("unlocked");
      orb.querySelector("span").textContent = "⌑";
      if (timeLocked) {
        badge.textContent = "TIME LOCKED";
        $("arStatus").textContent = `OPENS IN ${timeLeft(d.unlockAt)}`;
        $("arInstructions").innerHTML = `CAPSULE OPENS IN <b>${timeLeft(d.unlockAt)}</b>`;
        $("arBottomSub").textContent = "WAIT FOR UNLOCK DATE";
      } else {
        badge.textContent = "SEEKING";
        $("arStatus").textContent = `${fmtDistance(dist)} AWAY — MOVE WITHIN ${GEOFENCE_METERS}M`;
        $("arInstructions").innerHTML = `<b>${fmtDistance(dist)} away</b> — move within ${GEOFENCE_METERS}m to unlock`;
        $("arBottomSub").textContent = `LOCKED UNTIL ≤ ${GEOFENCE_METERS}M PROXIMITY`;
      }
    }
  }

  async function openAR() {
    if (!activeDrop) activeDrop = getHuntTarget();
    if (!activeDrop) {
      toast("NO ACTIVE SIGNALS NEARBY", "error");
      return;
    }
    // Request iOS 13+ DeviceOrientation permission synchronously inside user gesture if needed
    if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
      try { await window.DeviceOrientationEvent.requestPermission(); } catch { /* ignore */ }
    }
    startCompassTracking();

    arTouchYawOffset = 0;
    arTouchPitchOffset = 0;
    wasInRangeInAR = false;
    collapseMinimap();
    closeModal("pinModal");
    $("arScreen").classList.remove("hidden");
    $("arTopBar").classList.remove("hidden");
    $("arTargetBar").classList.remove("hidden");
    $("arBearingRing").classList.remove("hidden");
    $("arCrosshair").classList.remove("hidden");
    $("arDistancePanel").classList.remove("hidden");
    $("arSpatialTarget").classList.remove("hidden");
    $("arOrb").classList.remove("hidden");
    $("arInstructions").classList.remove("hidden");
    $("arBottomBar").classList.remove("hidden");
    $("revealCard").classList.add("hidden");
    $("mediaRevealStage").classList.add("hidden");
    updateMinimapVisibility();
    renderMiniDrops();
    updateMinimap();
    updateARHuntHUD();

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        $("cameraVideo").srcObject = cameraStream;
        await $("cameraVideo").play().catch(() => {});
        $("arScreen").classList.add("camera-on");
      } catch {
        $("arScreen").classList.remove("camera-on");
        toast("CAMERA UNAVAILABLE · USING AR RADAR GRID");
      }
    } else {
      $("arScreen").classList.remove("camera-on");
    }
    setupAim();
  }

  function setupAim() {
    const orb = $("arOrb"), screen = $("arScreen");
    let lastPtr = null;

    // Touch/mouse drag across AR viewfinder shifts yaw & pitch for devices without compass/gyro
    screen.onpointerdown = (e) => {
      if (e.target.closest("button") && e.target.closest("button") !== orb) return;
      lastPtr = { x: e.clientX, y: e.clientY };
    };
    screen.onpointermove = (e) => {
      if (!lastPtr) return;
      const dx = e.clientX - lastPtr.x, dy = e.clientY - lastPtr.y;
      lastPtr = { x: e.clientX, y: e.clientY };
      arTouchYawOffset = (arTouchYawOffset + dx * 0.45 + 360) % 360;
      arTouchPitchOffset = Math.max(-45, Math.min(45, arTouchPitchOffset - dy * 0.25));
      updateHeadingUI();
    };
    screen.onpointerup = () => { lastPtr = null; };
    screen.onpointercancel = () => { lastPtr = null; };
  }

  function playBassDrop() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx(), now = ctx.currentTime, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(95, now);
      osc.frequency.exponentialRampToValueAtTime(28, now + 0.42);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.22, now + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.6);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.62);
      setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch { /* ignore */ }
  }

  async function resolveLocalMediaUrl(d) {
    if (d.mediaUrl && !d.mediaUrl.startsWith("local:")) return d.mediaUrl;
    const blob = await LocalMediaDB.get(d.id);
    if (!blob) return "";
    if (activeRevealObjectUrl) URL.revokeObjectURL(activeRevealObjectUrl);
    activeRevealObjectUrl = URL.createObjectURL(blob);
    return activeRevealObjectUrl;
  }

  async function unlockDrop() {
    if (!activeDrop) return;
    const d = activeDrop;
    const pos = position();

    if (d.unlockAt && d.unlockAt > Date.now()) {
      toast("THIS TIME CAPSULE IS STILL LOCKED", "error");
      return;
    }

    const clientDist = distanceMeters(pos, { lat: d.lat, lng: d.lng });
    if (clientDist > GEOFENCE_METERS) {
      toast(`${fmtDistance(clientDist)} away — move within ${GEOFENCE_METERS}m to unlock.`, "error");
      return;
    }

    let revealed = {
      mediaType: d.mediaType || "text",
      content: d.content || "",
      mediaUrl: d.mediaUrl || "",
      caption: d.caption || "",
      clue: d.clue || "",
      mystery: d.mystery,
      senderName: d.senderName || "Ghost",
      senderTag: d.senderTag || "@ghost",
      pointsAwarded: d.unlocked ? 0 : 1
    };

    // Server-side authoritative Haversine <= 30m & Time Capsule check via Supabase RPC
    if (isLiveSupabase() && d.fromSupabase) {
      $("arStatus").textContent = `VERIFYING ${GEOFENCE_METERS}M GEOFENCE ON SERVER...`;
      try {
        const { data: rpc, error } = await sb.rpc("unlock_drop", {
          drop_id: d.id,
          user_lat: pos.lat,
          user_lng: pos.lng,
          claimer_tag: state.user?.tag || null
        });
        if (error) {
          toast(`UNLOCK ERROR: ${error.message}`, "error");
          $("arStatus").textContent = "VERIFICATION FAILED";
          return;
        }
        if (!rpc?.ok) {
          toast(rpc?.error || "CANNOT UNLOCK THIS DROP", "error");
          $("arStatus").textContent = "SIGNAL LOCKED";
          return;
        }
        revealed = {
          mediaType: rpc.media_type || d.mediaType,
          content: rpc.text_content || "",
          mediaUrl: rpc.media_url || "",
          caption: rpc.caption || "",
          clue: rpc.clue || "",
          mystery: Boolean(rpc.is_anonymous),
          senderName: rpc.sender_name || d.senderName,
          senderTag: rpc.sender_tag || d.senderTag,
          pointsAwarded: rpc.points_awarded ?? (d.unlocked ? 0 : 1)
        };
      } catch (err) {
        console.warn("unlock_drop RPC failed:", err);
        toast("NETWORK ERROR VERIFYING DROP", "error");
        return;
      }
    } else {
      // Local mode: resolve blob from IndexedDB/Memory
      if (revealed.mediaType !== "text") {
        revealed.mediaUrl = await resolveLocalMediaUrl(d);
      }
      if (!d.unlocked) {
        Store.update((s) => {
          const found = s.drops.find((x) => x.id === d.id);
          if (found) found.unlocked = true;
          if (!s.unlocked.includes(d.id)) {
            s.unlocked.push(d.id);
            s.crowns = (s.crowns || 0) + 1;
          }
        });
      }
    }

    // Update local state after successful unlock
    d.unlocked = true;
    Store.update((s) => {
      const found = s.drops.find((x) => x.id === d.id);
      if (found) found.unlocked = true;
      if (!s.unlocked.includes(d.id)) {
        s.unlocked.push(d.id);
        if (isLiveSupabase() && revealed.pointsAwarded > 0) {
          s.crowns = (s.crowns || 0) + revealed.pointsAwarded;
        }
      }
    });
    state = Store.get();
    activeDrop = d;
    renderDrops();
    syncIdentity();
    navigator.vibrate?.([100, 50, 200]);
    playBassDrop();

    // Hide scanner reticle & hunt HUD
    $("arTopBar").classList.add("hidden");
    $("arTargetBar").classList.add("hidden");
    $("arBearingRing").classList.add("hidden");
    $("arCrosshair").classList.add("hidden");
    $("arEdgeHint").classList.add("hidden");
    $("arSpatialTarget").classList.add("hidden");
    $("arDistancePanel").classList.add("hidden");
    $("arOrb").classList.add("hidden");
    $("arInstructions").classList.add("hidden");
    $("arBottomBar").classList.add("hidden");
    collapseMinimap();

    // Render Snapchat-style Full-Screen Media Reveal for Photo / Video
    if (revealed.mediaType === "photo" || revealed.mediaType === "video") {
      showMediaReveal(d, revealed);
    } else {
      showCardReveal(d, revealed);
    }
  }

  function showCardReveal(d, revealed) {
    $("arTopBar").classList.remove("hidden");
    $("arStatus").textContent = "SIGNAL DECRYPTED";
    $("revealTitle").textContent =
      d.unlockAt ? "TIME CAPSULE OPENED" :
      revealed.mediaType === "voice" ? "VOICE SIGNAL FOUND" :
      "YOU FOUND IT.";

    const bodyText = revealed.mystery
      ? (revealed.clue ? `CLUE: ${revealed.clue}\n\n${revealed.content || "A hidden voice signal awaits below."}` : (revealed.content || "A hidden voice signal awaits below."))
      : (revealed.content || "A voice note was left here.");
    $("revealContent").textContent = bodyText;

    if (revealed.mystery) {
      $("revealedBy").textContent = `SENDER REVEALED · ${revealed.senderName} ${revealed.senderTag}`;
      $("revealedBy").classList.remove("hidden");
    } else {
      $("revealedBy").textContent = `FROM · ${revealed.senderName} ${revealed.senderTag}`;
      $("revealedBy").classList.remove("hidden");
    }

    $("revealPoints").innerHTML = revealed.pointsAwarded > 0
      ? `+${revealed.pointsAwarded} <span>TURF POINT</span>`
      : `CLAIMED <span>ALREADY IN COLLECTION</span>`;

    const voiceEl = $("revealedVoice");
    const fallbackBtn = $("playVoiceFallback");
    fallbackBtn.classList.add("hidden");

    if (revealed.mediaType === "voice" && revealed.mediaUrl) {
      voiceEl.src = revealed.mediaUrl;
      voiceEl.classList.remove("hidden");
      voiceEl.play().catch(() => {
        fallbackBtn.classList.remove("hidden");
      });
    } else {
      voiceEl.pause();
      voiceEl.removeAttribute("src");
      voiceEl.classList.add("hidden");
      if (revealed.mediaType === "voice") toast("VOICE AUDIO UNAVAILABLE FOR THIS DROP", "error");
    }
    $("revealCard").classList.remove("hidden");
  }

  function showMediaReveal(d, revealed) {
    const stage = $("mediaRevealStage");
    const imgEl = $("revealedPhoto");
    const vidEl = $("revealedVideo");
    const muteBtn = $("mediaMuteBtn");
    const playBtn = $("mediaPlayBtn");

    imgEl.classList.add("hidden");
    imgEl.removeAttribute("src");
    vidEl.pause();
    vidEl.classList.add("hidden");
    vidEl.removeAttribute("src");
    muteBtn.classList.add("hidden");
    playBtn.classList.add("hidden");

    $("mediaTypePill").textContent = d.unlockAt
      ? `TIME CAPSULE · ${revealed.mediaType.toUpperCase()}`
      : revealed.mediaType === "video" ? "VIDEO SNAP" : "PHOTO SNAP";
    $("mediaSenderLabel").textContent = revealed.mystery
      ? `REVEALED: ${revealed.senderName} ${revealed.senderTag}`
      : `${revealed.senderName} ${revealed.senderTag}`;

    if (revealed.caption) {
      $("revealedCaption").textContent = revealed.caption;
      $("revealedCaption").classList.remove("hidden");
    } else {
      $("revealedCaption").classList.add("hidden");
    }

    if (revealed.mystery && revealed.clue) {
      $("mediaCluePill").textContent = `CLUE: ${revealed.clue}`;
      $("mediaCluePill").classList.remove("hidden");
    } else {
      $("mediaCluePill").classList.add("hidden");
    }

    $("mediaPointsBadge").innerHTML = revealed.pointsAwarded > 0
      ? `+${revealed.pointsAwarded} <span>TURF POINT</span>`
      : `CLAIMED <span>VIEWING SNAP</span>`;

    if (revealed.mediaType === "photo") {
      if (revealed.mediaUrl) {
        imgEl.src = revealed.mediaUrl;
        imgEl.classList.remove("hidden");
      } else {
        toast("PHOTO MEDIA UNAVAILABLE", "error");
      }
    } else if (revealed.mediaType === "video") {
      if (revealed.mediaUrl) {
        vidEl.src = revealed.mediaUrl;
        vidEl.muted = true; // Start muted so iOS/Android autoplay succeeds reliably
        vidEl.loop = true;
        vidEl.playsInline = true;
        vidEl.classList.remove("hidden");
        muteBtn.classList.remove("hidden");
        playBtn.classList.remove("hidden");
        muteBtn.textContent = "🔇 UNMUTE";
        playBtn.textContent = "❚❚ PAUSE";
        vidEl.play().catch(() => {
          playBtn.textContent = "▶ PLAY";
        });
      } else {
        toast("VIDEO MEDIA UNAVAILABLE", "error");
      }
    }

    stage.classList.remove("hidden");
    updateMinimapVisibility();
  }

  function closeAR() {
    stopStream(cameraStream);
    cameraStream = null;
    $("cameraVideo").srcObject = null;

    // Stop any playing reveal media cleanly
    $("revealedVoice").pause();
    $("revealedVoice").removeAttribute("src");
    $("revealedVideo").pause();
    $("revealedVideo").removeAttribute("src");
    $("revealedPhoto").removeAttribute("src");

    if (activeRevealObjectUrl) {
      URL.revokeObjectURL(activeRevealObjectUrl);
      activeRevealObjectUrl = null;
    }

    $("arScreen").classList.add("hidden");
    $("arScreen").classList.remove("camera-on");

    if (orientationHandler) {
      window.removeEventListener("deviceorientation", orientationHandler);
      orientationHandler = null;
    }
    $("arScreen").onpointerdown = null;
    $("arScreen").onpointermove = null;
    $("arScreen").onpointerup = null;
    $("arScreen").onpointercancel = null;
    arTouchYawOffset = 0;
    arTouchPitchOffset = 0;
    wasInRangeInAR = false;
    collapseMinimap();

    const wasRevealed = !$("revealCard").classList.contains("hidden") || !$("mediaRevealStage").classList.contains("hidden");
    $("revealCard").classList.add("hidden");
    $("mediaRevealStage").classList.add("hidden");
    updateMinimapVisibility();
    updateHeadingUI();

    if (wasRevealed) {
      activeDrop = null;
      renderMiniDrops();
      updateMinimap();
    } else if (activeDrop) {
      openModal("pinModal");
    }
  }

  // =========================================================================
  // EVENT BINDINGS & BOOT
  // =========================================================================
  function bindEvents() {
    $("displayName").addEventListener("input", updateTagPreview);
    $("displayName").addEventListener("keydown", (e) => { if (e.key === "Enter") completeOnboarding(); });
    $("startButton").addEventListener("click", completeOnboarding);

    $("avatarColors").addEventListener("click", (e) => {
      const b = e.target.closest(".color-swatch");
      if (!b) return;
      selectedColor = b.dataset.color;
      document.querySelectorAll(".color-swatch").forEach((x) => x.classList.toggle("selected", x === b));
    });

    $("profileButton").onclick = () => { syncIdentity(); openModal("profileModal"); };
    $("crownButton").onclick = () => { syncIdentity(); openModal("profileModal"); };
    $("friendsButton").onclick = () => { renderFriends(); openModal("friendsModal"); };

    $("copyInvite").onclick = async () => {
      if (!state.user) return;
      const url = `${location.origin}${location.pathname}?add=${encodeURIComponent(state.user.tag)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast("INVITE LINK COPIED");
      } catch {
        prompt("COPY YOUR INVITE LINK", url);
      }
    };

    $("addFriendButton").onclick = () => addFriendByTag($("friendSearch").value);
    $("friendSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") addFriendByTag($("friendSearch").value); });

    $("createButton").onclick = openCreate;
    $("quickCreate").onclick = openCreate;
    document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => closeModal(b.dataset.close); });

    ["friendsModal", "profileModal", "pinModal", "onboardingModal", "createSheet"].forEach((id) => {
      $(id).addEventListener("click", (e) => {
        if (e.target.id === id && id !== "onboardingModal") closeModal(id);
      });
    });

    $("editIdentity").onclick = () => { closeModal("profileModal"); showOnboarding(true); };
    $("demoButton").onclick = toggleDemo;
    $("demoStepButton").onclick = moveDemo;
    $("locateButton").onclick = () => {
      if (!state.demoMode) startLocation();
      else map?.setView([position().lat, position().lng], 18, { animate: true });
    };
    $("brandHome").onclick = () => map?.setView([position().lat, position().lng], 17, { animate: true });
    $("zoomIn").onclick = () => map?.zoomIn();
    $("zoomOut").onclick = () => map?.zoomOut();

    // Create Drop type switcher
    document.querySelectorAll(".type-card").forEach((b) => { b.onclick = () => selectType(b.dataset.type); });
    $("dropText").addEventListener("input", () => { $("charCount").textContent = $("dropText").value.length; });
    $("mysteryToggle").onchange = () => $("clueGroup").classList.toggle("hidden", !$("mysteryToggle").checked);
    document.querySelectorAll(".expiry-option").forEach((b) => {
      b.onclick = () => {
        selectedExpiry = b.dataset.expiry;
        document.querySelectorAll(".expiry-option").forEach((x) => x.classList.toggle("selected", x === b));
        $("capsuleDateGroup").classList.toggle("hidden", selectedExpiry !== "capsule");
      };
    });

    // Voice bindings
    $("recordButton").onclick = startVoiceRecording;
    $("stopRecordButton").onclick = stopVoiceRecording;
    $("rerecordButton").onclick = () => {
      voiceBlob = null;
      if (voicePreviewUrl) { URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = null; }
      $("voicePreview").pause();
      resetVoiceUI();
    };

    // Photo Snap bindings
    $("openPhotoCamBtn").onclick = openPhotoCamera;
    $("photoFlipBtn").onclick = () => { photoFacing = photoFacing === "environment" ? "user" : "environment"; openPhotoCamera(); };
    $("photoShutterBtn").onclick = capturePhotoFromCamera;
    $("photoCamCancelBtn").onclick = resetPhotoUI;
    $("photoUploadInput").onchange = (e) => handlePhotoUpload(e.target.files?.[0]);
    $("retakePhotoBtn").onclick = () => {
      photoBlob = null;
      if (photoPreviewUrl) { URL.revokeObjectURL(photoPreviewUrl); photoPreviewUrl = null; }
      $("photoUploadInput").value = "";
      resetPhotoUI();
    };

    // Video Snap bindings
    $("openVideoCamBtn").onclick = openVideoCamera;
    $("videoFlipBtn").onclick = () => { videoFacing = videoFacing === "environment" ? "user" : "environment"; openVideoCamera(); };
    $("videoRecToggleBtn").onclick = toggleVideoRecord;
    $("videoCamCancelBtn").onclick = resetVideoUI;
    $("videoUploadInput").onchange = (e) => handleVideoUpload(e.target.files?.[0]);
    $("retakeVideoBtn").onclick = () => {
      videoBlob = null;
      if (videoPreviewUrl) { URL.revokeObjectURL(videoPreviewUrl); videoPreviewUrl = null; }
      $("videoUploadInput").value = "";
      resetVideoUI();
    };

    // Step 2 & Deploy
    $("toRecipients").onclick = toRecipients;
    $("backToCreate").onclick = () => {
      $("createStepTwo").classList.add("hidden");
      $("createStepOne").classList.remove("hidden");
      $("stepDot2").classList.remove("active");
      $("stepDot1").classList.add("active");
    };
    $("recipientList").addEventListener("change", () => {
      $("sendSummary").textContent = `${document.querySelectorAll(".recipient-check:checked").length} FRIENDS SELECTED`;
    });
    $("dropHereButton").onclick = createDrop;

    // AR & Reveals & Interactive Tactical Radar
    $("huntButton").onclick = openNearestHunt;
    $("huntLockedARButton").onclick = openAR;
    $("openARButton").onclick = openAR;
    $("arNextTargetBtn").onclick = cycleHuntTarget;
    $("arDemoStepBtn").onclick = moveDemo;
    $("arOrb").onclick = unlockDrop;
    $("closeAR").onclick = closeAR;
    $("finishReveal").onclick = closeAR;
    $("closeMediaReveal").onclick = closeAR;
    $("finishMediaReveal").onclick = closeAR;
    $("tacticalMinimap").onclick = toggleMinimapExpand;
    $("miniExpandBtn").onclick = toggleMinimapExpand;
    $("radarBackdrop").onclick = collapseMinimap;
    $("radarDropStrip").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-drop-id]");
      if (chip) {
        e.stopPropagation();
        selectRadarDrop(chip.dataset.dropId);
      }
    });

    $("playVoiceFallback").onclick = () => {
      $("revealedVoice").play().then(() => $("playVoiceFallback").classList.add("hidden")).catch(() => toast("TAP AUDIO CONTROLS TO PLAY", "error"));
    };

    $("mediaMuteBtn").onclick = () => {
      const v = $("revealedVideo");
      v.muted = !v.muted;
      $("mediaMuteBtn").textContent = v.muted ? "🔇 UNMUTE" : "🔊 SOUND ON";
    };
    $("mediaPlayBtn").onclick = () => {
      const v = $("revealedVideo");
      if (v.paused) {
        v.play().catch(() => {});
        $("mediaPlayBtn").textContent = "❚❚ PAUSE";
      } else {
        v.pause();
        $("mediaPlayBtn").textContent = "▶ PLAY";
      }
    };

    $("capsuleDate").min = localDateTimeMin();
  }

  function tick() {
    if (activeDrop && !$("pinModal").classList.contains("hidden")) updatePinCard();
    if (!$("arScreen").classList.contains("hidden")) updateARHuntHUD();
    state = Store.get();
    if (state.drops.some(isExpired)) {
      Store.update((d) => { d.drops = d.drops.filter((x) => !isExpired(x)); });
      state = Store.get();
      renderDrops();
    }
  }

  async function boot() {
    bindEvents();
    handleInviteParam();
    if (!state.user) {
      showOnboarding();
      updateSyncUI();
      updateMinimapVisibility();
    } else {
      syncIdentity();
      initMap();
      if (isLiveSupabase()) {
        await syncUserToSupabase(state.user);
        await loadSupabaseState();
        subscribeRealtime();
      }
    }
    setInterval(tick, 1000);
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
