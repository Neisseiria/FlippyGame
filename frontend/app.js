const $ = (id) => document.getElementById(id);

// --- ID joueur (stable)
const playerId = localStorage.getItem("flippy_playerId") || crypto.randomUUID();
localStorage.setItem("flippy_playerId", playerId);

// --- state
let currentRoomId = null;
let pollTimer = null;
let lastRoom = null;

// pending blobs (preview avant envoi)
let pendingSeedBlob = null;
let pendingMineBlob = null;

// recording state
let recStream = null;
let recMediaRecorder = null;
let recChunks = [];
let recTimer = null;
let recStartTs = 0;
let recAutoStopTimeout = null;
let recMode = null; // "seed" | "mine"
let isRecording = false;

// ---------- helpers ----------
function setStatus(msg, ok = true) {
  const el = $("status");
  if (!el) return;
  el.innerHTML = ok ? `<span class="good">${msg}</span>` : `<span class="bad">${msg}</span>`;
}

function apiBase() {
  return (localStorage.getItem("flippy_api") || $("apiUrl")?.value || "")
    .trim()
    .replace(/\/+$/, "");
}

function setApi(url) {
  localStorage.setItem("flippy_api", url.trim().replace(/\/+$/, ""));
}

function getName() {
  return (localStorage.getItem("flippy_name") || "").trim();
}

function setName(n) {
  localStorage.setItem("flippy_name", String(n || "").trim());
}

async function apiJson(path, opts = {}) {
  const base = apiBase();
  if (!base) throw new Error("API URL manquante");
  const res = await fetch(base + path, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "API error");
  return json;
}

async function pingApi() {
  const base = apiBase();
  if (!base) throw new Error("API URL manquante");
  const res = await fetch(base + "/");
  const txt = await res.text().catch(() => "");
  if (!res.ok) throw new Error("API non joignable");
  return txt || "OK";
}

function attachAudio(el, blobOrUrl, label = "Audio") {
  const url = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  el.innerHTML = `<div class="muted">${label}</div><audio controls src="${url}"></audio>`;
}

async function uploadAudio(roomId, blob) {
  const base = apiBase();
  const fd = new FormData();
  fd.append("playerId", playerId);
  fd.append("audio", blob, "clip.webm");

  const res = await fetch(base + `/room/${roomId}/audio`, { method: "POST", body: fd });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "Upload error");
  return json; // { room }
}

function seedServerUrl(room) {
  const base = apiBase();
  if (!base || !room?.seedPlayerId || !currentRoomId) return null;
  return `${base}/room/${currentRoomId}/audio/${room.seedPlayerId}`;
}

// ---------- reverse audio (seed reversed) ----------
async function fetchArrayBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Fetch audio failed");
  return await res.arrayBuffer();
}

function audioBufferToWavBlob(buffer) {
  const numCh = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = length * blockAlign;
  const bufferSize = 44 + dataSize;

  const ab = new ArrayBuffer(bufferSize);
  const view = new DataView(ab);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      let sample = buffer.getChannelData(ch)[i];
      sample = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: "audio/wav" });
}

async function reverseAudioToBlob(arrayBuffer) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    Array.prototype.reverse.call(audioBuffer.getChannelData(ch));
  }
  return audioBufferToWavBlob(audioBuffer);
}

// ---------- recording ----------
function setRecordUi(mode, recording) {
  if (mode === "seed") {
    $("recSeed").disabled = recording;
    $("stopSeed").disabled = !recording;
  } else if (mode === "mine") {
    $("recMine").disabled = recording;
    $("stopMine").disabled = !recording;
  }
}

function setCountdown(mode, text) {
  if (mode === "seed") $("seedCountdown").textContent = text;
  if (mode === "mine") $("mineCountdown").textContent = text;
}

function clearCountdown(mode) {
  setCountdown(mode, "");
}

function clearTimers() {
  if (recTimer) clearInterval(recTimer);
  recTimer = null;
  if (recAutoStopTimeout) clearTimeout(recAutoStopTimeout);
  recAutoStopTimeout = null;
}

function cleanupRecorderOnly() {
  // ne touche pas aux pending blobs
  try {
    if (recStream) recStream.getTracks().forEach((t) => t.stop());
  } catch {}
  recStream = null;
  recMediaRecorder = null;
  recChunks = [];
  recMode = null;
  isRecording = false;
  clearTimers();
}

async function startRecording(mode) {
  if (isRecording) return; // évite double start

  // reset UI preview du mode
  if (mode === "seed") {
    pendingSeedBlob = null;
    $("seedControls").style.display = "none";
    $("seedAudio").innerHTML = "";
  } else {
    pendingMineBlob = null;
    $("mineControls").style.display = "none";
    $("mineAudio").innerHTML = "";
  }

  recMode = mode;
  isRecording = true;

  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    isRecording = false;
    setStatus("Micro indisponible (autorisation ? micro ?) ❌", false);
    throw e;
  }

  recChunks = [];
  recMediaRecorder = new MediaRecorder(recStream);

  recMediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recChunks.push(e.data);
  };

  recMediaRecorder.onstop = () => {
    // IMPORTANT: stop = async, on termine ici
    const blob = new Blob(recChunks, { type: "audio/webm" });

    if (mode === "seed") {
      pendingSeedBlob = blob;
      attachAudio($("seedAudio"), blob, "Preview (local)");
      $("seedControls").style.display = "flex";
      setStatus("Preview seed prête. Tu peux Envoyer ✅");
    } else {
      pendingMineBlob = blob;
      attachAudio($("mineAudio"), blob, "Preview (local)");
      $("mineControls").style.display = "flex";
      setStatus("Preview tentative prête. Tu peux Envoyer ✅");
    }

    clearCountdown(mode);
    setRecordUi(mode, false);
    cleanupRecorderOnly();
  };

  // UI + timer
  setRecordUi(mode, true);
  recStartTs = Date.now();
  setCountdown(mode, "🎙️ 0.0s");

  clearTimers();
  recTimer = setInterval(() => {
    const s = (Date.now() - recStartTs) / 1000;
    setCountdown(mode, `🎙️ ${s.toFixed(1)}s (max 5.0)`);
  }, 100);

  recMediaRecorder.start();

  // auto stop à 5s
  recAutoStopTimeout = setTimeout(() => {
    try {
      if (recMediaRecorder && recMediaRecorder.state !== "inactive") recMediaRecorder.stop();
    } catch {}
  }, 5000);
}

function stopRecording(mode) {
  // si polling/render a changé l'UI, on se base sur l'état interne
  if (!isRecording || !recMediaRecorder) return;
  if (recMode !== mode) return;

  setCountdown(mode, "⏹ Stop…");
  clearTimers();

  try {
    if (recMediaRecorder.state !== "inactive") recMediaRecorder.stop();
  } catch (e) {
    setStatus("Stop failed: " + e.message, false);
  }
}

// ---------- render ----------
function renderRoom(room) {
  lastRoom = room;

  $("game").style.display = "block";
  $("roomLabel").textContent = currentRoomId || "";
  $("phaseLine").textContent = `Phase: ${room.phase} | Audios: ${room.audioPlayers.length}/${room.players.length}`;

  $("players").innerHTML = room.players
    .map((p) => {
      const me = p.id === playerId ? " (toi)" : "";
      const has = room.audioPlayers.includes(p.id) ? " ✅" : "";
      return `<li>${p.name}${me}${has}</li>`;
    })
    .join("");

  // blocs
  $("seedBlock").style.display = room.phase === "seed" ? "block" : "none";
  $("mimicBlock").style.display = room.phase === "mimic" ? "block" : "none";
  $("resultsBlock").style.display = room.phase === "results" ? "block" : "none";

  const isSeedPlayer = room.seedPlayerId === playerId;

  // ⚠️ IMPORTANT : ne pas “écraser” les boutons pendant un enregistrement
  const lockUi = isRecording; // si on enregistre, on laisse setRecordUi gérer

  // Seed phase
  if (room.phase === "seed") {
    const seedName = room.players.find((p) => p.id === room.seedPlayerId)?.name || "Joueur 1";
    $("seedWho").textContent = isSeedPlayer
      ? "C’est toi le seed. Enregistre, écoute, puis envoie."
      : `C’est ${seedName} qui enregistre. Toi tu attends.`;

    if (!lockUi) {
      $("recSeed").disabled = !isSeedPlayer;
      $("stopSeed").disabled = true;
    }

    if (!isSeedPlayer) {
      $("seedControls").style.display = "none";
      pendingSeedBlob = null;
      $("seedAudio").innerHTML = "";
    }
  }

  // Mimic phase: on propose l'écoute du seed depuis le serveur
  if (room.phase === "mimic") {
    // le seed ne joue pas en mimic
    if (!lockUi) {
      $("recMine").disabled = isSeedPlayer;
      $("stopMine").disabled = true;
    }

    // afficher le seed audio si disponible
    const seedUrl = seedServerUrl(room);
    if (seedUrl && room.audioPlayers.includes(room.seedPlayerId)) {
      // On met un lecteur "seed normal" dans seedAudio (dans le bloc seed caché)
      // et surtout, les boutons play… sont gérés par handlers plus bas.
    }
    if (isSeedPlayer) {
      $("mineControls").style.display = "none";
      pendingMineBlob = null;
      $("mineAudio").innerHTML = `<div class="muted">Tu es seed. Laisse les autres jouer.</div>`;
    }
  }

  // si on sort des phases, on ne wipe pas le seed serveur (sinon pas de réécoute)
  // On nettoie seulement les previews locales si nécessaire.
  if (room.phase !== "seed") {
    $("seedControls").style.display = "none";
    pendingSeedBlob = null;
    // NE PAS vider seedAudio ici: on veut pouvoir réécouter après envoi via serveur
    if (!lockUi) $("stopSeed").disabled = true;
    clearCountdown("seed");
  }
  if (room.phase !== "mimic") {
    $("mineControls").style.display = "none";
    pendingMineBlob = null;
    if (!lockUi) $("stopMine").disabled = true;
    clearCountdown("mine");
  }

  // Astuce UX : en mimic, si le seed audio est dispo, on le montre directement dans mineBlock
  if (room.phase === "mimic") {
    const seedUrl = seedServerUrl(room);
    if (seedUrl && room.audioPlayers.includes(room.seedPlayerId)) {
      // petit lecteur seed normal au-dessus des boutons
      // on l’injecte dans seedWho si tu veux, mais simple : dans mineCountdown si vide
      // Ici on ne touche pas au HTML, donc on ne crée pas de nouvel élément.
      // (Les boutons Play gèrent l'écoute.)
    }
  }
}

// ---------- polling ----------
async function poll() {
  if (!currentRoomId) return;
  try {
    const { room } = await apiJson(`/room/${currentRoomId}`);
    renderRoom(room);
  } catch (e) {
    setStatus("Polling error: " + e.message, false);
    stopPoll();
  }
}

function startPoll() {
  stopPoll();
  poll();
  pollTimer = setInterval(poll, 1500);
}

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

// ---------- actions ----------
async function joinRoom(roomId) {
  const name = $("name").value.trim() || getName() || "Joueur";
  setName(name);

  const { room } = await apiJson(`/room/${roomId}/join`, {
    method: "POST",
    body: JSON.stringify({ name, playerId }),
  });

  currentRoomId = roomId;
  setStatus("Rejoint ✅");
  renderRoom(room);
  startPoll();
}

// ---------- init ----------
window.addEventListener("load", () => {
  $("apiUrl").value = localStorage.getItem("flippy_api") || "";
  $("name").value = getName();
  $("me").textContent = `playerId: ${playerId.slice(0, 8)}…`;
  setStatus("Prête. Valide l’API puis crée/rejoins une room.");
});

// ---------- UI handlers ----------
$("saveName").onclick = () => {
  const n = $("name").value.trim();
  if (!n) return setStatus("Mets un pseudo 🙂", false);
  setName(n);
  setStatus("Pseudo enregistré ✅");
};

$("saveApi").onclick = async () => {
  try {
    const url = $("apiUrl").value.trim();
    if (!url) return setStatus("Mets l’URL Render", false);
    setApi(url);
    $("apiUrl").value = apiBase();
    const txt = await pingApi();
    setStatus("API OK ✅ " + txt);
  } catch (e) {
    setStatus("API KO: " + e.message, false);
  }
};

$("createRoom").onclick = async () => {
  try {
    if (!apiBase()) return setStatus("Valide l’API d’abord 👇", false);

    const n = $("name").value.trim() || getName() || "Joueur";
    $("name").value = n;
    setName(n);

    const { roomId } = await apiJson("/room", { method: "POST", body: JSON.stringify({}) });
    $("roomId").value = roomId;
    setStatus("Room créée ✅ " + roomId);

    await joinRoom(roomId);
  } catch (e) {
    setStatus("Create room error: " + e.message, false);
  }
};

$("joinRoom").onclick = async () => {
  try {
    if (!apiBase()) return setStatus("Valide l’API d’abord 👇", false);
    const roomId = $("roomId").value.trim().toUpperCase();
    if (!roomId) return setStatus("Entre un code room", false);
    await joinRoom(roomId);
  } catch (e) {
    setStatus("Join error: " + e.message, false);
  }
};

// ----- Seed recording -----
$("recSeed").onclick = async () => {
  try {
    setStatus("Enregistrement seed…");
    await startRecording("seed");
  } catch {}
};

$("stopSeed").onclick = () => {
  stopRecording("seed");
};

$("redoSeed").onclick = () => {
  pendingSeedBlob = null;
  $("seedAudio").innerHTML = "";
  $("seedControls").style.display = "none";
  setStatus("Ok, refais un seed 😄");
};

$("sendSeed").onclick = async () => {
  try {
    if (!currentRoomId) return setStatus("Pas de room", false);
    if (!pendingSeedBlob) return setStatus("Aucun enregistrement à envoyer", false);

    setStatus("Upload seed…");
    const out = await uploadAudio(currentRoomId, pendingSeedBlob);

    // Après envoi : on affiche la version serveur (réécoutable)
    const url = seedServerUrl(out.room);
    if (url) attachAudio($("seedAudio"), url, "Seed (serveur)");

    pendingSeedBlob = null;
    $("seedControls").style.display = "none";
    setStatus("Seed envoyé ✅");
    renderRoom(out.room);
  } catch (e) {
    setStatus("Send seed error: " + e.message, false);
  }
};

// ----- Mimic recording -----
$("recMine").onclick = async () => {
  try {
    setStatus("Enregistrement tentative…");
    await startRecording("mine");
  } catch {}
};

$("stopMine").onclick = () => {
  stopRecording("mine");
};

$("redoMine").onclick = () => {
  pendingMineBlob = null;
  $("mineAudio").innerHTML = "";
  $("mineControls").style.display = "none";
  setStatus("On efface, on refait 😄");
};

$("sendMine").onclick = async () => {
  try {
    if (!currentRoomId) return setStatus("Pas de room", false);
    if (!pendingMineBlob) return setStatus("Aucun enregistrement à envoyer", false);

    setStatus("Upload tentative…");
    const out = await uploadAudio(currentRoomId, pendingMineBlob);

    // on garde un lecteur serveur pour ta tentative aussi
    const base = apiBase();
    const url = `${base}/room/${currentRoomId}/audio/${playerId}`;
    attachAudio($("mineAudio"), url, "Ta tentative (serveur)");

    pendingMineBlob = null;
    $("mineControls").style.display = "none";
    setStatus("Tentative envoyée ✅");
    renderRoom(out.room);
  } catch (e) {
    setStatus("Send error: " + e.message, false);
  }
};

// ----- Play seed buttons (normal / reversed) -----
$("playSeedNormal").onclick = async () => {
  try {
    const room = lastRoom;
    const url = seedServerUrl(room);
    if (!url) return setStatus("Seed introuvable", false);
    const a = new Audio(url);
    await a.play();
    setStatus("Lecture seed (normal) ✅");
  } catch (e) {
    setStatus("Erreur lecture: " + e.message, false);
  }
};

$("playSeedReversed").onclick = async () => {
  try {
    const room = lastRoom;
    const url = seedServerUrl(room);
    if (!url) return setStatus("Seed introuvable", false);

    setStatus("Reverse…");
    const ab = await fetchArrayBuffer(url);
    const blob = await reverseAudioToBlob(ab);
    const a = new Audio(URL.createObjectURL(blob));
    await a.play();
    setStatus("Lecture seed (à l’envers) ✅");
  } catch (e) {
    setStatus("Erreur reverse: " + e.message, false);
  }
};

// Reset
$("reset").onclick = async () => {
  try {
    const { room } = await apiJson(`/room/${currentRoomId}/reset`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    setStatus("Room reset ✅");
    renderRoom(room);
  } catch (e) {
    setStatus("Reset error: " + e.message, false);
  }
};
