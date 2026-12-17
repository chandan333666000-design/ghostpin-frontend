/* GHOSTPIN — Camera-First Real-World AR Game (Supabase + PWA) */
(() => {
  "use strict";

  // =========================================================================
  // SUPABASE CONFIGURATION (LIVE PROJECT)
  // =========================================================================
  const SUPABASE_URL = "https://lvcmcsocpltqsndanfuo.supabase.co";
  const SUPABASE_ANON_KEY = "sb_publishable_0CPdmFx6No4qD50wZsRd-A_6lG_zcsu";
  const MEDIA_BUCKET = "ghostpin-media";

  const $ = (id) => document.getElementById(id);
  const STORE_KEY = "ghostpin_v3";
  const GEOFENCE_METERS = 5;
  const PROX_RING_METERS = 4.5;
  const PHOTO_MAX_BYTES = 500 * 1024;
  const VIDEO_MAX_BYTES = 5 * 1024 * 1024;
  const VIDEO_MAX_SECONDS = 10;
  const VOICE_MAX_SECONDS = 15;
  const COLORS = { friend: "#00f5d4", mystery: "#ff2a6d", capsule: "#9b5de5", public: "#ffc857" };

  let sb = null;
  if (SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase?.createClient) {
    try {
      sb = window.supabase.createClient(SUPABASE_URL.trim(), SUPABASE_ANON_KEY.trim());
    } catch (err) {
      console.error("Supabase init failed:", err);
    }
  }
  const isLiveSupabase = () => Boolean(sb);

  // Persistent one-time user session, connected friends, cached drops, and notifications
  const Store = {
    read() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || null; } catch { return null; } },
    write(data) { try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* quota guard */ } },
    init() {
      let d = this.read();
      if (!d) {
        d = { user: null, friends: [], drops: [], unlocked: [], crowns: 0, notifications: [], lastLatLng: null };
        this.write(d);
      }
      if (!Array.isArray(d.notifications)) d.notifications = [];
      if (!Array.isArray(d.friends)) d.friends = [];
      if (!Array.isArray(d.drops)) d.drops = [];
      if (!Array.isArray(d.unlocked)) d.unlocked = [];
      return d;
    },
    get() { return this.read() || this.init(); },
    patch(p) { const d = this.get(); Object.assign(d, p); this.write(d); return d; },
    update(fn) { const d = this.get(); fn(d); this.write(d); return d; }
  };

  let state = Store.init();
  let miniMap = null, miniProxCircle = null, miniPlayerMarker = null, miniDropLayers = new Map();
  let currentPosition = null, gpsAccuracy = null, lastGpsFix = null, watchId = null, realtimeChannel = null;
  let activeDrop = null, selectedType = "text", selectedExpiry = "2h", selectedColor = "#00f5d4";
  let pendingInviteTag = null, pendingNotifDropId = null, notifBannerTimer = null, deferredInstallPrompt = null;
  let userHeadingDeg = 0, hasCompassHeading = false, arTouchYawOffset = 0, arPitchDeg = 65, arTouchPitchOffset = 0;
  let wasInRangeInAR = false, compassListener = null, cameraStream = null;

  // Creation media state
  let micStream = null, voiceRecorder = null, audioChunks = [], voiceBlob = null, voicePreviewUrl = null, voiceTimer = null, voiceSeconds = 0;
  let photoStream = null, photoFacing = "environment", photoBlob = null, photoPreviewUrl = null;
  let videoStream = null, videoFacing = "environment", videoRecorder = null, videoChunks = [], videoBlob = null, videoPreviewUrl = null, videoTimer = null, videoSeconds = 0, videoDurationSec = 0;

  // Utilities
  const escapeHTML = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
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
  const fmtDistance = (n) => (n < 10 ? `${n.toFixed(1)}m` : n < 1000 ? `${Math.round(n)}m` : `${(n / 1000).toFixed(1)}km`);
  const fmtBytes = (b) => (b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`);
  const fmtTime = (ts) => new Date(ts || Date.now()).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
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

  function openModal(id) {
    $(id).classList.remove("hidden");
    updateMinimapVisibility();
  }
  function closeModal(id) {
    $(id).classList.add("hidden");
    if (id === "createSheet") {
      stopAllCreateStreams();
      startMainCamera();
    }
    updateMinimapVisibility();
  }
  function setAvatar(el, name, color) {
    el.textContent = (name || "G").trim().charAt(0).toUpperCase();
    el.style.background = color || "#00f5d4";
    el.style.setProperty("--avatar", color || "#00f5d4");
  }

  function updateMinimapVisibility() {
    const mm = $("tacticalMinimap");
    if (!mm) return;
    const hide =
      !$("onboardingModal").classList.contains("hidden") ||
      !$("mediaRevealStage").classList.contains("hidden") ||
      !$("revealCard").classList.contains("hidden");
    mm.classList.toggle("hidden", hide);
    if (!hide && miniMap) setTimeout(() => miniMap.invalidateSize(), 60);
  }

  // =========================================================================
  // IDENTITY & ONE-TIME ONBOARDING
  // =========================================================================
  function syncIdentity() {
    const u = state.user;
    if (!u) return;
    setAvatar($("topAvatar"), u.name, u.color);
    $("inviteTag").textContent = u.tag;
    $("profileName").textContent = u.name.toUpperCase();
    $("profileTag").textContent = u.tag;
    setAvatar($("profileAvatar"), u.name, u.color);
    $("statDrops").textContent = state.drops.filter((d) => d.owner || d.senderTag?.toLowerCase() === u.tag.toLowerCase()).length;
    $("statUnlocked").textContent = state.unlocked.length;
    $("statCrowns").textContent = state.crowns || 0;
    $("profileSyncNote").textContent = isLiveSupabase()
      ? "SUPABASE REALTIME ACTIVE · PERSISTENT SESSION"
      : "SUPABASE CLIENT NOT READY";
    updateAlertsBadge();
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
    syncIdentity();
    toast(old ? "IDENTITY UPDATED" : `WELCOME TO GHOSTPIN, ${name.toUpperCase()}`);

    await startMainExperience();

    if (pendingInviteTag) {
      const tag = pendingInviteTag;
      pendingInviteTag = null;
      await addFriendByTag(tag, { fromInvite: true });
    }
  }

  // =========================================================================
  // REAL-TIME GPS & CAMERA HARDWARE MANAGEMENT (ZERO DEMO MODE)
  // =========================================================================
  async function startMainCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      $("arScreen").classList.remove("camera-on");
      return;
    }
    if (cameraStream && cameraStream.active) return;
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false
      });
      $("cameraVideo").srcObject = cameraStream;
      await $("cameraVideo").play().catch(() => {});
      $("arScreen").classList.add("camera-on");
    } catch {
      $("arScreen").classList.remove("camera-on");
      toast("CAMERA PERMISSION DENIED · USING AR RADAR VIEW", "error");
    }
  }

  function pauseMainCamera() {
    stopStream(cameraStream);
    cameraStream = null;
    $("cameraVideo").srcObject = null;
    $("arScreen").classList.remove("camera-on");
  }

  function setGpsUI(status, text) {
    const pill = $("gpsStatusPill");
    const gate = $("gpsGateBanner");
    pill.classList.remove("locked", "error");
    if (status === "locked") {
      pill.classList.add("locked");
      gate.classList.add("hidden");
    } else if (status === "error") {
      pill.classList.add("error");
      gate.classList.remove("hidden");
      $("gpsGateMsg").textContent = text;
    } else {
      gate.classList.add("hidden");
    }
    $("gpsStatusText").textContent = text;
  }

  function startLocation() {
    if (!navigator.geolocation) {
      setGpsUI("error", "GPS NOT SUPPORTED ON THIS DEVICE");
      toast("REAL GPS IS REQUIRED TO PLAY GHOSTPIN", "error");
      return;
    }
    setGpsUI("waiting", "LOCATING REAL GPS...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onGpsFix(pos);
        watchLocation();
      },
      (err) => {
        const msg = err?.code === 1
          ? "LOCATION PERMISSION DENIED · ENABLE GPS"
          : !window.isSecureContext
            ? "GPS REQUIRES HTTPS DEPLOYMENT"
            : "GPS SIGNAL UNAVAILABLE · STEP OUTSIDE";
        setGpsUI("error", msg);
        toast(msg, "error");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 }
    );
  }

  function watchLocation() {
    if (!navigator.geolocation) return;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition(
      onGpsFix,
      () => { /* ignore transient watch timeout */ },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
  }

  function onGpsFix(pos) {
    const next = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    gpsAccuracy = Math.round(pos.coords.accuracy || 0);
    if (lastGpsFix) {
      const moved = distanceMeters(lastGpsFix, next);
      if (moved >= 1.5) {
        if (!hasCompassHeading) userHeadingDeg = bearingDegrees(lastGpsFix, next);
        lastGpsFix = { ...next };
      }
    } else {
      lastGpsFix = { ...next };
    }
    currentPosition = next;
    Store.patch({ lastLatLng: next });
    setGpsUI("locked", gpsAccuracy ? `GPS ±${gpsAccuracy}M` : "GPS LOCKED");

    if (!$("createSheet").classList.contains("hidden")) {
      $("createGpsReadout").textContent = `${next.lat.toFixed(5)}, ${next.lng.toFixed(5)} · ±${gpsAccuracy || 5}M`;
      $("dropLocationText").textContent = `${next.lat.toFixed(5)}, ${next.lng.toFixed(5)} · 5M UNLOCK ZONE`;
    }
    updateMinimap();
    updateHeadingUI();
    updateARHuntHUD();
  }

  // =========================================================================
  // COMPASS & INTERACTIVE EXPANDABLE RADAR (ESRI DARK BASE + REFERENCE)
  // =========================================================================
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
        updateARHuntHUD();
        return;
      }
      hasCompassHeading = true;
      userHeadingDeg = (deg + 360) % 360;
      updateHeadingUI();
    };
    window.addEventListener("deviceorientationabsolute", compassListener, true);
    window.addEventListener("deviceorientation", compassListener, true);
  }

  function updateHeadingUI() {
    const effective = (userHeadingDeg + arTouchYawOffset + 360) % 360;
    const cone = $("miniHeadingCone");
    if (cone) cone.style.transform = `translate(-50%, -50%) rotate(${effective}deg)`;
    const mapCone = $("miniMapCone");
    if (mapCone) mapCone.style.transform = `translate(-50%, -50%) rotate(${effective}deg)`;
    const degEl = $("miniHeadingDeg");
    if (degEl) degEl.textContent = `${cardinalDir(effective)} ${Math.round(effective)}°`;
    updateARHuntHUD();
  }

  function initMiniMap() {
    if (miniMap || !$("miniMap")) return;
    const initial = currentPosition || state.lastLatLng || { lat: 20.5937, lng: 78.9629 };
    const initialZoom = currentPosition || state.lastLatLng ? 18 : 4;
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
    }).setView([initial.lat, initial.lng], initialZoom);

    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16, maxZoom: 20, zIndex: 1
    }).addTo(miniMap);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      maxNativeZoom: 16, maxZoom: 20, zIndex: 2
    }).addTo(miniMap);

    miniProxCircle = L.circle([initial.lat, initial.lng], {
      radius: PROX_RING_METERS,
      color: "#00f5d4",
      weight: 1.5,
      opacity: 0.8,
      fillColor: "#00f5d4",
      fillOpacity: 0.14,
      interactive: false
    }).addTo(miniMap);

    miniPlayerMarker = L.marker([initial.lat, initial.lng], {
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

  function dropIconGlyph(d) {
    if (d.unlockAt) return "∞";
    return d.mediaType === "photo" ? "◉" : d.mediaType === "video" ? "▶" : d.mediaType === "voice" ? "◖" : "✎";
  }

  function dropTypeShort(d) {
    if (d.unlockAt) return "CAPSULE";
    return d.mediaType === "photo" ? "PHOTO" : d.mediaType === "video" ? "VIDEO" : d.mediaType === "voice" ? "VOICE" : "MESSAGE";
  }

  function getHuntTarget() {
    const list = visibleDrops();
    if (!list.length) return null;
    if (activeDrop) {
      const still = list.find((d) => d.id === activeDrop.id);
      if (still) return still;
    }
    if (!currentPosition) return list[0];
    return [...list].sort((a, b) => distanceMeters(currentPosition, a) - distanceMeters(currentPosition, b))[0] || null;
  }

  function renderRadarDropStrip() {
    const strip = $("radarDropStrip");
    if (!strip) return;
    const list = visibleDrops();
    const sorted = currentPosition
      ? [...list].sort((a, b) => distanceMeters(currentPosition, a) - distanceMeters(currentPosition, b))
      : list;
    const target = getHuntTarget();
    const expanded = $("tacticalMinimap")?.classList.contains("expanded");
    $("radarCountBadge").textContent = expanded ? `${sorted.length} DROP${sorted.length === 1 ? "" : "S"}` : "";

    if (!sorted.length) {
      strip.innerHTML = '<div class="radar-empty">NO REAL DROPS NEARBY YET · TAP + DROP TO LEAVE ONE</div>';
      return;
    }
    strip.innerHTML = sorted.map((d) => {
      const dist = currentPosition ? distanceMeters(currentPosition, { lat: d.lat, lng: d.lng }) : null;
      const inRange = dist != null && dist <= GEOFENCE_METERS;
      const color = dropColor(d);
      const isTarget = Boolean(target && target.id === d.id);
      const senderTxt = d.mystery ? "MYSTERY" : `FROM ${d.senderName}`;
      return `<button type="button" class="radar-drop-chip${isTarget ? " active" : ""}" data-drop-id="${escapeHTML(d.id)}" style="--chip:${color}">
        <div class="radar-drop-chip-top"><span>${dropIconGlyph(d)} ${dropTypeShort(d)}</span><span>${inRange ? "OPEN READY" : "LOCKED"}</span></div>
        <strong>${dist != null ? (inRange ? `≤ ${GEOFENCE_METERS}m` : fmtDistance(dist)) : "GPS..."}</strong>
        <small>${escapeHTML(senderTxt)}</small>
      </button>`;
    }).join("");
  }

  function selectRadarDrop(id) {
    const found = visibleDrops().find((d) => d.id === id);
    if (!found) return;
    activeDrop = found;
    wasInRangeInAR = false;
    collapseMinimap();
    renderMiniDrops();
    updateMinimap();
    updateARHuntHUD();
    toast(`LOCKED ONTO ${dropTypeShort(found)} DROP`);
  }

  function renderMiniDrops() {
    if (!miniMap) return;
    miniDropLayers.forEach((layer) => miniMap.removeLayer(layer));
    miniDropLayers.clear();
    const expanded = $("tacticalMinimap")?.classList.contains("expanded");
    const target = getHuntTarget();

    visibleDrops().forEach((d) => {
      const color = dropColor(d);
      const isTarget = Boolean(target && target.id === d.id);
      const dist = currentPosition ? distanceMeters(currentPosition, { lat: d.lat, lng: d.lng }) : null;
      const html = expanded
        ? `<div class="mini-blip-pin${isTarget ? " target" : ""}" style="--blip:${color}"><b>${dropIconGlyph(d)}</b><span>${dist != null ? fmtDistance(dist) : "•"}</span></div>`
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
    const expanded = $("tacticalMinimap")?.classList.contains("expanded");
    const pos = currentPosition || state.lastLatLng;
    if (pos) {
      if (miniProxCircle) miniProxCircle.setLatLng([pos.lat, pos.lng]);
      if (miniPlayerMarker) miniPlayerMarker.setLatLng([pos.lat, pos.lng]);
    }

    if (!expanded && pos) {
      miniMap.setView([pos.lat, pos.lng], 18, { animate: false });
    } else if (expanded && fitOnExpand && pos) {
      const list = visibleDrops();
      const pts = [[pos.lat, pos.lng], ...list.filter((d) => distanceMeters(pos, d) < 5000).map((d) => [d.lat, d.lng])];
      if (pts.length > 1) miniMap.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 17, animate: false });
      else miniMap.setView([pos.lat, pos.lng], 17, { animate: false });
    }

    const target = getHuntTarget();
    const distEl = $("miniTargetDist");
    if (!distEl) return;
    if (!currentPosition) { distEl.textContent = "NO GPS"; distEl.classList.remove("ready"); return; }
    if (!target) { distEl.textContent = "CLEAR"; distEl.classList.remove("ready"); return; }
    const dist = distanceMeters(currentPosition, { lat: target.lat, lng: target.lng });
    const inRange = dist <= GEOFENCE_METERS;
    distEl.textContent = inRange ? `≤ ${GEOFENCE_METERS}M` : fmtDistance(dist);
    distEl.classList.toggle("ready", inRange);
    if (expanded) renderRadarDropStrip();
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

  function toggleMinimapExpand(e) {
    if (e) e.stopPropagation();
    const mm = $("tacticalMinimap");
    if (!mm) return;
    const isExpanded = mm.classList.contains("expanded");
    if (isExpanded) {
      if (e?.target?.closest("#miniExpandBtn") || e?.target?.id === "radarBackdrop") collapseMinimap();
      return;
    }
    expandMinimap();
  }

  // =========================================================================
  // CAMERA-FIRST AR HUNT & FLOATING 3D SPACE BOX
  // =========================================================================
  function updateARHuntHUD() {
    const list = visibleDrops();
    const d = getHuntTarget();
    const emptyEl = $("arEmptyField");
    const spatialEl = $("arSpatialTarget");

    $("arNextTargetBtn").classList.toggle("hidden", list.length <= 1);

    if (!d) {
      emptyEl.classList.remove("hidden");
      spatialEl.classList.add("hidden");
      $("arEdgeHint").classList.add("hidden");
      $("arStatusBadge").textContent = "FIELD CLEAR";
      $("arStatusBadge").classList.remove("ready");
      $("arTargetTypePill").textContent = "0 DROPS";
      $("arDistanceReadout").textContent = "--m";
      $("arAlignBadge").textContent = currentPosition ? "NO TARGETS" : "WAIT GPS";
      $("arBearingLabel").textContent = "TAP + DROP TO PLACE A REAL-WORLD DROP";
      $("arProxFill").style.width = "0%";
      return;
    }

    emptyEl.classList.add("hidden");
    spatialEl.classList.remove("hidden");
    activeDrop = d;
    $("arTargetTypePill").textContent = `${dropIconGlyph(d)} ${dropTypeShort(d)}`;

    if (!currentPosition) {
      $("arStatusBadge").textContent = "WAIT GPS";
      $("arStatusBadge").classList.remove("ready");
      $("arDistanceReadout").textContent = "--m";
      $("arAlignBadge").textContent = "GPS NEEDED";
      $("arBearingLabel").textContent = "ENABLE LOCATION FOR REAL-WORLD DISTANCE";
      $("arOrbTypeTag").textContent = `${dropIconGlyph(d)} ${dropTypeShort(d)}`;
      $("arOrbDistTag").textContent = "WAIT GPS";
      $("arOpenDropBtn").classList.add("hidden");
      return;
    }

    const dist = distanceMeters(currentPosition, { lat: d.lat, lng: d.lng });
    const timeLocked = Boolean(d.unlockAt && d.unlockAt > Date.now());
    const inRange = dist <= GEOFENCE_METERS && !timeLocked;

    const targetBearing = bearingDegrees(currentPosition, { lat: d.lat, lng: d.lng });
    const effectiveHeading = (userHeadingDeg + arTouchYawOffset + 360) % 360;
    const rel = angleDelta(targetBearing, effectiveHeading);
    const aligned = Math.abs(rel) <= 22;

    // 3D floating drop box movement across camera space
    const maxShiftX = Math.min(148, window.innerWidth * 0.39);
    const clampedRel = Math.max(-38, Math.min(38, rel));
    const shiftX = (clampedRel / 38) * maxShiftX;
    const effectivePitch = Math.max(15, Math.min(115, arPitchDeg + arTouchPitchOffset));
    const shiftY = Math.max(-95, Math.min(95, (65 - effectivePitch) * 2.1));

    spatialEl.style.transform = `translate(calc(-50% + ${shiftX.toFixed(1)}px), calc(-50% + ${shiftY.toFixed(1)}px))`;
    const box = $("arDropBox");
    box.classList.toggle("unlocked", inRange);
    box.classList.toggle("locked", !inRange);
    $("arOrbTypeTag").textContent = `${dropIconGlyph(d)} ${dropTypeShort(d)}`;
    $("arOrbDistTag").textContent = fmtDistance(dist);
    $("arBoxGlyph").textContent = dropIconGlyph(d);
    $("arOrbSenderTag").textContent = d.mystery ? "MYSTERY SIGNAL" : `FROM ${d.senderTag || d.senderName}`;
    $("arOpenDropBtn").classList.toggle("hidden", !inRange);

    const edgeHint = $("arEdgeHint");
    if (Math.abs(rel) > 36) {
      edgeHint.classList.remove("hidden", "left", "right");
      edgeHint.classList.add(rel > 0 ? "right" : "left");
      edgeHint.textContent = rel > 0 ? `${Math.round(rel)}° ▶` : `◀ ${Math.round(-rel)}°`;
    } else {
      edgeHint.classList.add("hidden");
    }

    $("arBearingArrow").style.transform = `rotate(${rel}deg)`;
    $("arBearingRing").classList.toggle("aligned", aligned || inRange);
    $("arCrosshair").classList.toggle("aligned", aligned || inRange);
    $("arAlignBadge").classList.toggle("aligned", aligned || inRange);
    $("arAlignBadge").textContent = inRange ? "≤ 5M IN RANGE" : aligned ? "ALIGNED" : rel > 0 ? "TURN RIGHT" : "TURN LEFT";

    $("arDistanceReadout").textContent = fmtDistance(dist);
    $("arBearingLabel").textContent = `BEARING ${Math.round(targetBearing)}° ${cardinalDir(targetBearing)} · ${
      inRange ? "TAP OPEN TO REVEAL" : aligned ? "WALK STRAIGHT AHEAD" : Math.abs(rel) > 135 ? "BEHIND YOU" : rel > 0 ? `${Math.round(rel)}° RIGHT` : `${Math.round(-rel)}° LEFT`
    }`;
    $("arProxFill").style.width = `${Math.max(4, Math.min(100, 100 - ((dist - GEOFENCE_METERS) / 45) * 100))}%`;

    const badge = $("arStatusBadge");
    if (inRange) {
      if (!wasInRangeInAR) {
        wasInRangeInAR = true;
        navigator.vibrate?.(65);
      }
      badge.textContent = `IN RANGE ≤ ${GEOFENCE_METERS}M`;
      badge.classList.add("ready");
    } else {
      wasInRangeInAR = false;
      badge.classList.remove("ready");
      badge.textContent = timeLocked ? `OPENS ${timeLeft(d.unlockAt)}` : "HUNTING";
    }
  }

  function cycleHuntTarget() {
    const list = visibleDrops();
    if (!list.length) return;
    const sorted = currentPosition
      ? [...list].sort((a, b) => distanceMeters(currentPosition, a) - distanceMeters(currentPosition, b))
      : list;
    const idx = sorted.findIndex((d) => d.id === activeDrop?.id);
    activeDrop = sorted[(idx + 1) % sorted.length];
    wasInRangeInAR = false;
    renderMiniDrops();
    updateMinimap();
    updateARHuntHUD();
    toast(`HUNTING ${dropTypeShort(activeDrop)} DROP`);
  }

  function setupAim() {
    const screen = $("arScreen");
    let lastPtr = null;
    screen.onpointerdown = (e) => {
      if (e.target.closest("button, aside, .modal-backdrop, .sheet-backdrop, .ar-box-3d")) return;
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

  // =========================================================================
  // SUPABASE SYNC, REALTIME & FRIEND NOTIFICATIONS
  // =========================================================================
  function normalizeSupabaseDrop(row) {
    const myTag = state.user?.tag?.toLowerCase() || "";
    const unlockedSet = new Set(state.unlocked || []);
    return {
      id: row.id,
      mediaType: row.media_type || "text",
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
      await sb.from("users").upsert(
        { tag: user.tag, display_name: user.name, avatar_color: user.color, last_seen: new Date().toISOString() },
        { onConflict: "tag" }
      );
    } catch (err) {
      console.warn("User upsert warning:", err);
    }
  }

  async function loadSupabaseState() {
    if (!isLiveSupabase() || !state.user) return;
    try {
      const { data: scoreRows } = await sb.from("turf_scores").select("drop_id, points").eq("user_tag", state.user.tag);
      const unlockedIds = (scoreRows || []).map((r) => r.drop_id);
      const totalCrowns = (scoreRows || []).reduce((acc, r) => acc + (r.points || 1), 0);

      const { data: friendLinks } = await sb.from("friends").select("friend_tag").eq("user_tag", state.user.tag);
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
      } else if (state.friends.length) {
        // Re-sync locally persisted friends to Supabase if needed
        for (const f of state.friends) {
          await sb.from("friends").upsert({ user_tag: state.user.tag, friend_tag: f.tag }, { onConflict: "user_tag,friend_tag" });
        }
        loadedFriends = state.friends;
      }

      const { data: dropRows, error: dropErr } = await sb
        .from("drops")
        .select("id, sender_tag, sender_name, sender_color, media_type, is_anonymous, clue, expiry_at, unlock_date, lat, lng, is_public, recipient_tags, created_at")
        .gt("expiry_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(200);

      if (dropErr) {
        toast("SUPABASE SYNC ERROR · CHECK SQL SETUP", "error");
        return;
      }

      const normalized = (dropRows || []).map(normalizeSupabaseDrop);
      Store.patch({ unlocked: unlockedIds, crowns: totalCrowns, friends: loadedFriends, drops: normalized });
      state = Store.get();

      renderFriends();
      renderMiniDrops();
      updateMinimap();
      updateARHuntHUD();
      syncIdentity();
    } catch (err) {
      console.warn("loadSupabaseState failed:", err);
      toast("NETWORK UNREACHABLE · USING SAVED CACHE", "error");
    }
  }

  function pushDropNotification(d) {
    const myTag = state.user?.tag?.toLowerCase() || "";
    if (!d || d.owner) return;
    const isDirect = myTag && Array.isArray(d.recipientTags) && d.recipientTags.some((t) => t.toLowerCase() === myTag);
    const isFromFriend = state.friends.some((f) => f.tag.toLowerCase() === (d.senderTag || "").toLowerCase());
    if (!isDirect && !isFromFriend && !d.isPublic) return;

    const already = state.notifications.some((n) => n.dropId === d.id);
    if (already) return;

    const typeLabel = dropTypeShort(d);
    const senderLabel = d.mystery ? "MYSTERY PLAYER" : `${d.senderName} (${d.senderTag})`;
    const dist = currentPosition ? ` · ${fmtDistance(distanceMeters(currentPosition, d))} away` : "";
    const alertObj = {
      id: `n_${d.id}`,
      dropId: d.id,
      title: `NEW ${typeLabel} DROP`,
      body: `From ${senderLabel}${dist}`,
      createdAt: Date.now(),
      read: false
    };

    Store.update((s) => {
      s.notifications.unshift(alertObj);
      s.notifications = s.notifications.slice(0, 30);
    });
    state = Store.get();
    updateAlertsBadge();
    navigator.vibrate?.([80, 40, 80]);

    // Show live clickable alert banner
    pendingNotifDropId = d.id;
    $("notifBannerTitle").textContent = alertObj.title;
    $("notifBannerSub").textContent = alertObj.body;
    $("liveNotifBanner").classList.remove("hidden");
    if (notifBannerTimer) clearTimeout(notifBannerTimer);
    notifBannerTimer = setTimeout(() => $("liveNotifBanner").classList.add("hidden"), 7500);
  }

  function updateAlertsBadge() {
    const unread = (state.notifications || []).filter((n) => !n.read).length;
    const badge = $("alertCount");
    badge.textContent = unread > 9 ? "9+" : String(unread);
    badge.classList.toggle("hidden", unread === 0);
  }

  function renderAlertsList() {
    const listEl = $("alertsList");
    const alerts = state.notifications || [];
    if (!alerts.length) {
      listEl.innerHTML = '<p class="fine-print" style="text-align:center;padding:18px 0;">NO DROP ALERTS YET · CONNECT A FRIEND TO RECEIVE LIVE NOTIFICATIONS</p>';
      return;
    }
    listEl.innerHTML = alerts.map((n) => {
      const stillActive = visibleDrops().some((d) => d.id === n.dropId);
      return `<button type="button" class="alert-item${n.read ? "" : " unread"}" data-alert-drop="${escapeHTML(n.dropId)}" data-alert-id="${escapeHTML(n.id)}">
        <div>
          <b>${escapeHTML(n.title)}</b>
          <small>${escapeHTML(n.body)} · ${fmtTime(n.createdAt)}</small>
        </div>
        <span class="alert-go">${stillActive ? "HUNT →" : "EXPIRED"}</span>
      </button>`;
    }).join("");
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
          renderMiniDrops();
          updateMinimap();
          updateARHuntHUD();
          syncIdentity();
          pushDropNotification(d);
        })
        .on("postgres_changes", { event: "DELETE", schema: "public", table: "drops" }, (payload) => {
          const oldId = payload.old?.id;
          if (!oldId) return;
          Store.update((s) => { s.drops = s.drops.filter((x) => x.id !== oldId); });
          state = Store.get();
          renderMiniDrops();
          updateMinimap();
          updateARHuntHUD();
        })
        .subscribe();
    } catch (err) {
      console.warn("Realtime subscription error:", err);
    }
  }

  // =========================================================================
  // PERSISTENT FRIENDS & INVITE LINK (?add=TAG)
  // =========================================================================
  function friendMarkup(f, checkbox = false) {
    return `<div class="${checkbox ? "recipient-row" : "friend-row"}">
      <span class="friend-avatar" style="background:${escapeHTML(f.color)}">${escapeHTML((f.name || "F")[0].toUpperCase())}</span>
      <div class="friend-info"><b>${escapeHTML(f.name)}</b><small>${escapeHTML(f.tag)}</small></div>
      ${checkbox ? `<input type="checkbox" class="recipient-check" value="${escapeHTML(f.tag)}" checked aria-label="Select ${escapeHTML(f.name)}">` : `<span class="friend-state">● LINKED</span>`}
    </div>`;
  }

  function renderFriends() {
    $("friendList").innerHTML = state.friends.length
      ? state.friends.map((f) => friendMarkup(f)).join("")
      : '<p class="fine-print" style="text-align:center;padding:14px 0;">NO FRIENDS LINKED YET · SHARE YOUR INVITE LINK ABOVE</p>';
    $("friendCount").textContent = `${String(state.friends.length).padStart(2, "0")} CONNECTED`;
    $("recipientList").innerHTML = state.friends.length
      ? state.friends.map((f) => friendMarkup(f, true)).join("")
      : '<p class="fine-print" style="padding:8px 0;">ADD A FRIEND IN CREW OR TOGGLE PUBLIC TURF BELOW.</p>';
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
    if (state.friends.some((f) => f.tag.toLowerCase() === tag.toLowerCase())) {
      if (!fromInvite) toast("ALREADY IN YOUR CREW");
      return;
    }

    let resolved = null;
    if (isLiveSupabase() && state.user) {
      try {
        const { data: userMatch } = await sb.from("users").select("tag, display_name, avatar_color").ilike("tag", tag).maybeSingle();
        const targetTag = userMatch?.tag || tag;
        if (userMatch) {
          resolved = { id: `sb_${targetTag}`, name: userMatch.display_name, tag: targetTag, color: userMatch.avatar_color || "#00f5d4", online: true };
        }
        await sb.from("friends").upsert({ user_tag: state.user.tag, friend_tag: targetTag }, { onConflict: "user_tag,friend_tag" });
        // Mutual link when opened from an invite link so both friends stay connected
        if (fromInvite) {
          await sb.from("friends").upsert({ user_tag: targetTag, friend_tag: state.user.tag }, { onConflict: "user_tag,friend_tag" });
        }
      } catch (err) {
        console.warn("Friend link warning:", err);
      }
    }

    const friendObj = resolved || {
      id: `f_${tagBase(tag)}_${Date.now()}`,
      name: tag.replace(/^@/, "").split("#")[0].slice(0, 18) || "Player",
      tag,
      color: "#00f5d4",
      online: true
    };
    Store.update((d) => { d.friends.push(friendObj); });
    state = Store.get();
    renderFriends();
    $("friendSearch").value = "";
    toast(`${friendObj.name.toUpperCase()} LINKED TO YOUR CREW`);
  }

  function handleInviteParam() {
    const tag = new URLSearchParams(location.search).get("add");
    if (!tag) return;
    try { history.replaceState({}, "", location.pathname); } catch { /* ignore */ }
    if (!state.user) { pendingInviteTag = tag; return; }
    setTimeout(() => addFriendByTag(tag, { fromInvite: true }), 450);
  }

  // =========================================================================
  // REAL-WORLD CAMERA-ANCHORED DROP CREATION (NO MAP-TAP DROPPING)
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
    if (!currentPosition) {
      toast("WAITING FOR REAL GPS LOCK TO ANCHOR DROP", "error");
      startLocation();
      return;
    }
    resetCreateForm();
    openModal("createSheet");
  }

  function resetCreateForm() {
    stopAllCreateStreams();
    selectedType = "text";
    selectedExpiry = "2h";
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
    $("publicToggle").checked = state.friends.length === 0;
    $("createGpsReadout").textContent = currentPosition
      ? `${currentPosition.lat.toFixed(5)}, ${currentPosition.lng.toFixed(5)} · ±${gpsAccuracy || 5}M`
      : "LOCATING REAL GPS...";

    $("createStepOne").classList.remove("hidden");
    $("createStepTwo").classList.add("hidden");
    $("stepDot1").classList.add("active");
    $("stepDot2").classList.remove("active");

    $("textContentGroup").classList.remove("hidden");
    $("photoContentGroup").classList.add("hidden");
    $("voiceContentGroup").classList.add("hidden");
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
    $("photoContentGroup").classList.toggle("hidden", type !== "photo");
    $("voiceContentGroup").classList.toggle("hidden", type !== "voice");
    $("videoContentGroup").classList.toggle("hidden", type !== "video");
  }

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
      toast("VOICE RECORDING NOT SUPPORTED", "error");
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickSupportedMime(["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]);
      voiceRecorder = mime ? new MediaRecorder(micStream, { mimeType: mime }) : new MediaRecorder(micStream);
      audioChunks = [];
      voiceRecorder.ondataavailable = (e) => { if (e.data?.size) audioChunks.push(e.data); };
      voiceRecorder.onstop = () => {
        voiceBlob = new Blob(audioChunks, { type: voiceRecorder?.mimeType || mime || "audio/webm" });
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
    } catch {
      toast("MICROPHONE PERMISSION DENIED OR UNAVAILABLE", "error");
    }
  }

  function stopVoiceRecording() {
    if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
    if (voiceRecorder && voiceRecorder.state !== "inactive") { try { voiceRecorder.stop(); } catch {} }
    $("voiceOrb").classList.remove("recording");
    $("waveform").classList.remove("active");
    $("stopRecordButton").classList.add("hidden");
  }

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
      toast("CAMERA UNAVAILABLE · USE GALLERY UPLOAD", "error");
      return;
    }
    pauseMainCamera(); // Free rear camera hardware on Android before opening capture stream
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
    } catch {
      toast("CAMERA UNAVAILABLE · TRY GALLERY UPLOAD", "error");
      startMainCamera();
    }
  }

  async function compressCanvasToUnder500KB(drawFn, srcW, srcH) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    let scale = Math.min(1, 1280 / Math.max(srcW || 1, srcH || 1));
    const toBlobPromise = (mime, q) => new Promise((res) => canvas.toBlob((b) => res(b), mime, q));

    canvas.width = 2; canvas.height = 2;
    const probe = await toBlobPromise("image/webp", 0.8);
    const preferredMime = probe && probe.type === "image/webp" ? "image/webp" : "image/jpeg";

    for (let pass = 0; pass < 4; pass++) {
      const w = Math.max(160, Math.round(srcW * scale));
      const h = Math.max(160, Math.round(srcH * scale));
      canvas.width = w; canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      drawFn(ctx, w, h);
      for (const q of [0.84, 0.72, 0.58, 0.44, 0.32]) {
        const blob = await toBlobPromise(preferredMime, q);
        if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
      }
      scale *= 0.72;
    }
    return await toBlobPromise("image/jpeg", 0.28);
  }

  async function capturePhotoFromCamera() {
    const vid = $("photoCamVideo");
    const blob = await compressCanvasToUnder500KB((ctx, cw, ch) => {
      ctx.drawImage(vid, 0, 0, cw, ch);
    }, vid.videoWidth || 960, vid.videoHeight || 720);
    if (!blob) { toast("FAILED TO CAPTURE PHOTO", "error"); return; }
    stopStream(photoStream); photoStream = null;
    vid.srcObject = null;
    setPhotoResult(blob);
    startMainCamera();
  }

  async function handlePhotoUpload(file) {
    if (!file || !file.type.startsWith("image/")) {
      if (file) toast("PLEASE SELECT AN IMAGE FILE", "error");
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
      if (blob) setPhotoResult(blob);
    } catch {
      toast("COULD NOT PROCESS IMAGE", "error");
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  function setPhotoResult(blob) {
    photoBlob = blob;
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    photoPreviewUrl = URL.createObjectURL(blob);
    $("photoPreviewImg").src = photoPreviewUrl;
    $("photoSizeBadge").textContent = `${fmtBytes(blob.size)} · ${(blob.type.split("/")[1] || "jpg").toUpperCase()}`;
    $("photoPicker").classList.add("hidden");
    $("photoCamStage").classList.add("hidden");
    $("photoPreviewStage").classList.remove("hidden");
  }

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
    pauseMainCamera(); // Free rear camera hardware on Android before opening video capture
    stopStream(videoStream);
    try {
      try {
        videoStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: videoFacing }, width: { ideal: 720 }, height: { ideal: 1280 } },
          audio: true
        });
      } catch {
        videoStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: videoFacing }, width: { ideal: 720 }, height: { ideal: 1280 } },
          audio: false
        });
      }
      $("videoCamVideo").srcObject = videoStream;
      await $("videoCamVideo").play().catch(() => {});
      $("videoPicker").classList.add("hidden");
      $("videoPreviewStage").classList.add("hidden");
      $("videoCamStage").classList.remove("hidden");
      $("videoRecTimer").textContent = "00:00 / 00:10";
    } catch {
      toast("CAMERA UNAVAILABLE · TRY GALLERY UPLOAD", "error");
      startMainCamera();
    }
  }

  function toggleVideoRecord() {
    if (videoRecorder && videoRecorder.state === "recording") { stopVideoRecord(); return; }
    if (!videoStream) return;
    const mime = pickSupportedMime(["video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]);
    try {
      videoRecorder = new MediaRecorder(videoStream, mime ? { mimeType: mime, videoBitsPerSecond: 1800000 } : { videoBitsPerSecond: 1800000 });
    } catch {
      videoRecorder = new MediaRecorder(videoStream);
    }
    videoChunks = [];
    videoRecorder.ondataavailable = (e) => { if (e.data?.size) videoChunks.push(e.data); };
    videoRecorder.onstop = () => {
      const blob = new Blob(videoChunks, { type: videoRecorder?.mimeType || mime || "video/webm" });
      stopStream(videoStream); videoStream = null;
      $("videoCamVideo").srcObject = null;
      startMainCamera();
      if (blob.size > VIDEO_MAX_BYTES) {
        toast(`VIDEO IS ${fmtBytes(blob.size)} (MAX 5 MB)`, "error");
        resetVideoUI();
        return;
      }
      setVideoResult(blob, videoSeconds || 1);
    };
    videoRecorder.start(250);
    videoSeconds = 0;
    $("videoRecToggleBtn").classList.add("recording");
    $("videoRecTimer").classList.add("recording");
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
    if (videoRecorder && videoRecorder.state === "recording") { try { videoRecorder.stop(); } catch {} }
  }

  async function handleVideoUpload(file) {
    if (!file || !file.type.startsWith("video/")) {
      if (file) toast("PLEASE SELECT A VIDEO FILE", "error");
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
        v.onerror = reject;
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
    videoBlob = blob; videoDurationSec = sec || 0;
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    videoPreviewUrl = URL.createObjectURL(blob);
    const player = $("videoPreviewPlayer");
    player.src = videoPreviewUrl; player.muted = true; player.play().catch(() => {});
    $("videoSizeBadge").textContent = `${fmtBytes(blob.size)}${videoDurationSec ? ` · ${videoDurationSec}s` : ""}`;
    $("videoPicker").classList.add("hidden");
    $("videoCamStage").classList.add("hidden");
    $("videoPreviewStage").classList.remove("hidden");
  }

  function toRecipients() {
    if (!currentPosition) { toast("REAL GPS FIX REQUIRED BEFORE DROPPING", "error"); return; }
    if (selectedType === "text" && !$("dropText").value.trim()) { toast("WRITE A MESSAGE FIRST", "error"); return; }
    if (selectedType === "photo" && !photoBlob) { toast("TAKE OR UPLOAD A PHOTO FIRST", "error"); return; }
    if (selectedType === "voice" && !voiceBlob) { toast("RECORD A VOICE NOTE FIRST", "error"); return; }
    if (selectedType === "video" && !videoBlob) { toast("RECORD OR UPLOAD A VIDEO FIRST", "error"); return; }
    if (selectedExpiry === "capsule") {
      const date = new Date($("capsuleDate").value).getTime();
      if (!date || date < Date.now() + 60000) { toast("CHOOSE A FUTURE UNLOCK DATE", "error"); return; }
    }
    stopAllCreateStreams();
    startMainCamera();
    $("createStepOne").classList.add("hidden");
    $("createStepTwo").classList.remove("hidden");
    $("stepDot1").classList.remove("active");
    $("stepDot2").classList.add("active");
    $("dropLocationText").textContent = `${currentPosition.lat.toFixed(5)}, ${currentPosition.lng.toFixed(5)} · 5M UNLOCK ZONE`;
    renderFriends();
    updateSendSummary();
  }

  function updateSendSummary() {
    const count = document.querySelectorAll(".recipient-check:checked").length;
    const pub = $("publicToggle").checked;
    $("sendSummary").textContent = `${count} FRIEND${count === 1 ? "" : "S"} NOTIFIED${pub ? " · + PUBLIC TURF" : ""}`;
  }

  function mimeToExt(mime, fallback) {
    const mapExt = {
      "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png",
      "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/wav": "wav",
      "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov"
    };
    return mapExt[String(mime || "").split(";")[0].trim().toLowerCase()] || fallback;
  }

  async function createDrop() {
    if (!currentPosition) { toast("REAL GPS FIX REQUIRED TO DEPLOY", "error"); return; }
    const selectedTags = [...document.querySelectorAll(".recipient-check:checked")].map((el) => el.value);
    const isPublic = $("publicToggle").checked;
    if (!selectedTags.length && !isPublic) {
      toast("SELECT A FRIEND OR ENABLE PUBLIC TURF", "error");
      return;
    }
    if (!isLiveSupabase()) {
      toast("SUPABASE CLIENT NOT INITIALIZED", "error");
      return;
    }

    const btn = $("dropHereButton");
    btn.disabled = true;
    const origHTML = btn.innerHTML;
    btn.textContent = "ANCHORING IN REAL SPACE...";

    try {
      const now = Date.now();
      const unlockAt = selectedExpiry === "capsule" ? new Date($("capsuleDate").value).getTime() : null;
      const expiryMs = selectedExpiry === "2h"
        ? now + 7200000
        : selectedExpiry === "24h"
          ? now + 86400000
          : Math.max(now + 30 * 86400000, (unlockAt || now) + 7 * 86400000);
      const mystery = $("mysteryToggle").checked;
      const clue = $("mysteryClue").value.trim();
      const textContent = selectedType === "text" ? $("dropText").value.trim() : "";
      const caption = selectedType === "photo" ? $("photoCaption").value.trim() : selectedType === "video" ? $("videoCaption").value.trim() : "";
      const activeBlob = selectedType === "voice" ? voiceBlob : selectedType === "photo" ? photoBlob : selectedType === "video" ? videoBlob : null;

      let uploadedMediaUrl = "";
      if (activeBlob) {
        const ext = mimeToExt(activeBlob.type, selectedType === "photo" ? "webp" : selectedType === "video" ? "webm" : "webm");
        const filePath = `${selectedType}/${tagBase(state.user.tag)}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const { error: upErr } = await sb.storage
          .from(MEDIA_BUCKET)
          .upload(filePath, activeBlob, { contentType: activeBlob.type.split(";")[0] || "application/octet-stream", upsert: false });
        if (upErr) { toast(`UPLOAD FAILED: ${upErr.message}`, "error"); return; }
        uploadedMediaUrl = sb.storage.from(MEDIA_BUCKET).getPublicUrl(filePath)?.data?.publicUrl || "";
      }

      const { data: inserted, error: insErr } = await sb.from("drops").insert({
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
        lat: currentPosition.lat,
        lng: currentPosition.lng,
        is_public: isPublic,
        recipient_tags: selectedTags
      }).select().single();

      if (insErr) { toast(`DROP FAILED: ${insErr.message}`, "error"); return; }

      const normalized = normalizeSupabaseDrop(inserted);
      normalized.content = textContent;
      normalized.mediaUrl = uploadedMediaUrl;
      normalized.caption = caption;
      Store.update((d) => {
        if (!d.drops.some((x) => x.id === normalized.id)) d.drops.unshift(normalized);
      });
      state = Store.get();
      activeDrop = normalized;
      closeModal("createSheet");
      renderMiniDrops();
      updateMinimap();
      updateARHuntHUD();
      syncIdentity();
      toast(selectedTags.length ? "DROP PLACED · CREW NOTIFIED IN REALTIME" : "DROP PLACED IN REAL SPACE");
    } catch (err) {
      console.error("createDrop error:", err);
      toast("FAILED TO PLACE DROP", "error");
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHTML;
    }
  }

  // =========================================================================
  // UNLOCKING (<= 5M HAVERSINE + SUPABASE RPC) & REVEAL WHO DROPPED IT
  // =========================================================================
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

  async function unlockDrop() {
    const d = getHuntTarget();
    if (!d) return;
    if (!currentPosition) {
      toast("REAL GPS LOCK REQUIRED TO OPEN", "error");
      return;
    }
    if (d.unlockAt && d.unlockAt > Date.now()) {
      toast(`TIME CAPSULE OPENS IN ${timeLeft(d.unlockAt)}`, "error");
      return;
    }

    const clientDist = distanceMeters(currentPosition, { lat: d.lat, lng: d.lng });
    if (clientDist > GEOFENCE_METERS) {
      toast(`${fmtDistance(clientDist)} away — walk within ${GEOFENCE_METERS}m to open.`, "error");
      return;
    }

    $("arOpenDropBtn").disabled = true;
    try {
      const { data: rpc, error } = await sb.rpc("unlock_drop", {
        drop_id: d.id,
        user_lat: currentPosition.lat,
        user_lng: currentPosition.lng,
        claimer_tag: state.user?.tag || null
      });
      if (error || !rpc?.ok) {
        toast(rpc?.error || error?.message || "COULD NOT UNLOCK DROP", "error");
        return;
      }

      const revealed = {
        mediaType: rpc.media_type || d.mediaType,
        content: rpc.text_content || "",
        mediaUrl: rpc.media_url || "",
        caption: rpc.caption || "",
        clue: rpc.clue || "",
        mystery: Boolean(rpc.is_anonymous),
        senderName: rpc.sender_name || d.senderName || "Ghost",
        senderTag: rpc.sender_tag || d.senderTag || "@ghost",
        senderColor: rpc.sender_color || d.senderColor || "#00f5d4",
        createdAt: rpc.created_at ? new Date(rpc.created_at).getTime() : d.createdAt,
        pointsAwarded: rpc.points_awarded ?? (d.unlocked ? 0 : 1)
      };

      d.unlocked = true;
      Store.update((s) => {
        const found = s.drops.find((x) => x.id === d.id);
        if (found) found.unlocked = true;
        if (!s.unlocked.includes(d.id)) s.unlocked.push(d.id);
        if (revealed.pointsAwarded > 0) s.crowns = (s.crowns || 0) + revealed.pointsAwarded;
      });
      state = Store.get();
      renderMiniDrops();
      updateMinimap();
      syncIdentity();
      navigator.vibrate?.([100, 50, 200]);
      playBassDrop();

      collapseMinimap();
      if (revealed.mediaType === "photo" || revealed.mediaType === "video") showMediaReveal(d, revealed);
      else showCardReveal(d, revealed);
    } catch (err) {
      console.warn("unlockDrop error:", err);
      toast("NETWORK ERROR UNLOCKING DROP", "error");
    } finally {
      $("arOpenDropBtn").disabled = false;
    }
  }

  function showCardReveal(d, revealed) {
    $("revealTitle").textContent = d.unlockAt
      ? "TIME CAPSULE OPENED"
      : revealed.mediaType === "voice" ? "VOICE DROP OPENED" : "MESSAGE OPENED";

    setAvatar($("revealedSenderAvatar"), revealed.senderName, revealed.senderColor);
    $("revealedSenderName").textContent = `DROPPED BY ${revealed.senderName.toUpperCase()}`;
    $("revealedSenderMeta").textContent = `${revealed.senderTag} · ${fmtTime(revealed.createdAt)}${revealed.mystery ? " · MYSTERY REVEALED" : ""}`;

    $("revealContent").textContent = revealed.content || (revealed.mediaType === "voice" ? "Listen to the voice drop below." : "");
    if (revealed.clue) {
      $("revealedClue").textContent = `CLUE: ${revealed.clue}`;
      $("revealedClue").classList.remove("hidden");
    } else {
      $("revealedClue").classList.add("hidden");
    }

    $("revealPoints").innerHTML = revealed.pointsAwarded > 0
      ? `+${revealed.pointsAwarded} <span>TURF POINT</span>`
      : `OPENED <span>ALREADY CLAIMED</span>`;

    const voiceEl = $("revealedVoice");
    $("playVoiceFallback").classList.add("hidden");
    if (revealed.mediaType === "voice" && revealed.mediaUrl) {
      voiceEl.src = revealed.mediaUrl;
      voiceEl.classList.remove("hidden");
      voiceEl.play().catch(() => $("playVoiceFallback").classList.remove("hidden"));
    } else {
      voiceEl.pause(); voiceEl.removeAttribute("src"); voiceEl.classList.add("hidden");
    }
    $("revealCard").classList.remove("hidden");
    updateMinimapVisibility();
  }

  function showMediaReveal(d, revealed) {
    const stage = $("mediaRevealStage");
    const imgEl = $("revealedPhoto");
    const vidEl = $("revealedVideo");
    const muteBtn = $("mediaMuteBtn");
    const playBtn = $("mediaPlayBtn");

    imgEl.classList.add("hidden"); imgEl.removeAttribute("src");
    vidEl.pause(); vidEl.classList.add("hidden"); vidEl.removeAttribute("src");
    muteBtn.classList.add("hidden"); playBtn.classList.add("hidden");

    $("mediaTypePill").textContent = d.unlockAt ? `TIME CAPSULE · ${revealed.mediaType.toUpperCase()}` : revealed.mediaType === "video" ? "VIDEO DROP" : "PHOTO DROP";
    $("mediaSenderLabel").textContent = `DROPPED BY ${revealed.senderName} (${revealed.senderTag}) · ${fmtTime(revealed.createdAt)}`;

    if (revealed.caption) { $("revealedCaption").textContent = revealed.caption; $("revealedCaption").classList.remove("hidden"); }
    else $("revealedCaption").classList.add("hidden");

    if (revealed.clue) { $("mediaCluePill").textContent = `CLUE: ${revealed.clue}`; $("mediaCluePill").classList.remove("hidden"); }
    else $("mediaCluePill").classList.add("hidden");

    $("mediaPointsBadge").innerHTML = revealed.pointsAwarded > 0 ? `+${revealed.pointsAwarded} <span>TURF POINT</span>` : `OPENED <span>VIEWING</span>`;

    if (revealed.mediaType === "photo" && revealed.mediaUrl) {
      imgEl.src = revealed.mediaUrl;
      imgEl.classList.remove("hidden");
    } else if (revealed.mediaType === "video" && revealed.mediaUrl) {
      vidEl.src = revealed.mediaUrl;
      vidEl.muted = true; vidEl.loop = true; vidEl.playsInline = true;
      vidEl.classList.remove("hidden");
      muteBtn.classList.remove("hidden"); playBtn.classList.remove("hidden");
      muteBtn.textContent = "🔇 UNMUTE"; playBtn.textContent = "❚❚ PAUSE";
      vidEl.play().catch(() => { playBtn.textContent = "▶ PLAY"; });
    }
    stage.classList.remove("hidden");
    updateMinimapVisibility();
  }

  function closeReveal() {
    $("revealedVoice").pause(); $("revealedVoice").removeAttribute("src");
    $("revealedVideo").pause(); $("revealedVideo").removeAttribute("src");
    $("revealedPhoto").removeAttribute("src");
    $("revealCard").classList.add("hidden");
    $("mediaRevealStage").classList.add("hidden");
    updateMinimapVisibility();
    updateARHuntHUD();
  }

  // =========================================================================
  // START EXPERIENCE & EVENTS
  // =========================================================================
  async function startMainExperience() {
    if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
      try { await window.DeviceOrientationEvent.requestPermission(); } catch { /* ignore */ }
    }
    initMiniMap();
    startCompassTracking();
    startLocation();
    await startMainCamera();
    setupAim();
    if (isLiveSupabase()) {
      await syncUserToSupabase(state.user);
      await loadSupabaseState();
      subscribeRealtime();
    }
    updateMinimapVisibility();
  }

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

    $("retryGpsBtn").onclick = startLocation;
    $("alertsButton").onclick = () => { renderAlertsList(); openModal("alertsModal"); };
    $("clearAlertsBtn").onclick = () => {
      Store.update((s) => s.notifications.forEach((n) => { n.read = true; }));
      state = Store.get();
      updateAlertsBadge();
      renderAlertsList();
    };
    $("alertsList").addEventListener("click", (e) => {
      const item = e.target.closest("[data-alert-drop]");
      if (!item) return;
      Store.update((s) => {
        const hit = s.notifications.find((n) => n.id === item.dataset.alertId);
        if (hit) hit.read = true;
      });
      state = Store.get();
      updateAlertsBadge();
      closeModal("alertsModal");
      selectRadarDrop(item.dataset.alertDrop);
    });
    $("liveNotifBanner").onclick = () => {
      $("liveNotifBanner").classList.add("hidden");
      if (pendingNotifDropId) selectRadarDrop(pendingNotifDropId);
    };

    $("helpButton").onclick = () => openModal("helpModal");
    $("dockHelpBtn").onclick = () => openModal("helpModal");
    $("profileButton").onclick = () => { syncIdentity(); openModal("profileModal"); };
    $("friendsButton").onclick = () => { renderFriends(); openModal("friendsModal"); };
    $("dockRadarBtn").onclick = () => expandMinimap();

    $("copyInvite").onclick = async () => {
      if (!state.user) return;
      const url = `${location.origin}${location.pathname}?add=${encodeURIComponent(state.user.tag)}`;
      try { await navigator.clipboard.writeText(url); toast("INVITE LINK COPIED"); }
      catch { prompt("COPY YOUR INVITE LINK", url); }
    };
    $("addFriendButton").onclick = () => addFriendByTag($("friendSearch").value);
    $("friendSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") addFriendByTag($("friendSearch").value); });

    $("createButton").onclick = openCreate;
    document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => closeModal(b.dataset.close); });
    ["friendsModal", "profileModal", "alertsModal", "helpModal", "createSheet"].forEach((id) => {
      $(id).addEventListener("click", (e) => { if (e.target.id === id) closeModal(id); });
    });
    $("editIdentity").onclick = () => { closeModal("profileModal"); showOnboarding(true); };

    // Drop creation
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

    $("recordButton").onclick = startVoiceRecording;
    $("stopRecordButton").onclick = stopVoiceRecording;
    $("rerecordButton").onclick = () => {
      voiceBlob = null;
      if (voicePreviewUrl) { URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = null; }
      $("voicePreview").pause(); resetVoiceUI();
    };

    $("openPhotoCamBtn").onclick = openPhotoCamera;
    $("photoFlipBtn").onclick = () => { photoFacing = photoFacing === "environment" ? "user" : "environment"; openPhotoCamera(); };
    $("photoShutterBtn").onclick = capturePhotoFromCamera;
    $("photoCamCancelBtn").onclick = () => { resetPhotoUI(); startMainCamera(); };
    $("photoUploadInput").onchange = (e) => handlePhotoUpload(e.target.files?.[0]);
    $("retakePhotoBtn").onclick = () => {
      photoBlob = null; if (photoPreviewUrl) { URL.revokeObjectURL(photoPreviewUrl); photoPreviewUrl = null; }
      $("photoUploadInput").value = ""; resetPhotoUI();
    };

    $("openVideoCamBtn").onclick = openVideoCamera;
    $("videoFlipBtn").onclick = () => { videoFacing = videoFacing === "environment" ? "user" : "environment"; openVideoCamera(); };
    $("videoRecToggleBtn").onclick = toggleVideoRecord;
    $("videoCamCancelBtn").onclick = () => { resetVideoUI(); startMainCamera(); };
    $("videoUploadInput").onchange = (e) => handleVideoUpload(e.target.files?.[0]);
    $("retakeVideoBtn").onclick = () => {
      videoBlob = null; if (videoPreviewUrl) { URL.revokeObjectURL(videoPreviewUrl); videoPreviewUrl = null; }
      $("videoUploadInput").value = ""; resetVideoUI();
    };

    $("toRecipients").onclick = toRecipients;
    $("backToCreate").onclick = () => {
      $("createStepTwo").classList.add("hidden"); $("createStepOne").classList.remove("hidden");
      $("stepDot2").classList.remove("active"); $("stepDot1").classList.add("active");
    };
    $("recipientList").addEventListener("change", updateSendSummary);
    $("publicToggle").addEventListener("change", updateSendSummary);
    $("dropHereButton").onclick = createDrop;

    // AR Hunt, Floating 3D Box & Interactive Radar
    $("arNextTargetBtn").onclick = cycleHuntTarget;
    $("arDropBox").onclick = unlockDrop;
    $("arOpenDropBtn").onclick = unlockDrop;
    $("finishReveal").onclick = closeReveal;
    $("closeMediaReveal").onclick = closeReveal;
    $("finishMediaReveal").onclick = closeReveal;
    $("tacticalMinimap").onclick = toggleMinimapExpand;
    $("miniExpandBtn").onclick = toggleMinimapExpand;
    $("radarBackdrop").onclick = collapseMinimap;
    $("radarDropStrip").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-drop-id]");
      if (chip) { e.stopPropagation(); selectRadarDrop(chip.dataset.dropId); }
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
      if (v.paused) { v.play().catch(() => {}); $("mediaPlayBtn").textContent = "❚❚ PAUSE"; }
      else { v.pause(); $("mediaPlayBtn").textContent = "▶ PLAY"; }
    };

    // PWA Install prompt (Android Chrome)
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      $("installAppBtn").classList.remove("hidden");
    });
    $("installAppBtn").onclick = async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      $("installAppBtn").classList.add("hidden");
    };

    $("capsuleDate").min = localDateTimeMin();
  }

  function tick() {
    state = Store.get();
    if (state.drops.some(isExpired)) {
      Store.update((d) => { d.drops = d.drops.filter((x) => !isExpired(x)); });
      state = Store.get();
      renderMiniDrops();
      updateMinimap();
    }
    updateARHuntHUD();
  }

  async function boot() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    bindEvents();
    handleInviteParam();
    if (!state.user) {
      showOnboarding();
    } else {
      syncIdentity();
      await startMainExperience();
    }
    setInterval(tick, 1000);
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
