import express from "express";
import cors from "cors";
import multer from "multer";
import { nanoid } from "nanoid";

const app = express();

app.use(cors({ origin: "*" }));
app.use(express.json());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024 },
});

// Rooms en mémoire (prototype)
// rooms.get(roomId) = { createdAt, phase, seedPlayerId, players: [{id,name}], audios: Map(playerId-> {mime, buffer}) }
const rooms = new Map();

function cleanOldRooms() {
  const now = Date.now();
  for (const [roomId, room] of rooms) {
    if (now - room.createdAt > 2 * 60 * 60 * 1000) {
      // 2h
      rooms.delete(roomId);
    }
  }
}
setInterval(cleanOldRooms, 10 * 60 * 1000);

function safeRoom(room) {
  return {
    createdAt: room.createdAt,
    phase: room.phase,
    seedPlayerId: room.seedPlayerId,
    players: room.players,
    audioPlayers: Array.from(room.audios.keys()),
  };
}

app.get("/", (req, res) => res.send("Flippy API OK"));

app.post("/room", (req, res) => {
  const roomId = nanoid(6).toUpperCase();
  const room = {
    createdAt: Date.now(),
    phase: "lobby", // lobby -> seed -> mimic -> results
    seedPlayerId: null,
    players: [],
    audios: new Map(),
  };
  rooms.set(roomId, room);
  res.json({ roomId, room: safeRoom(room) });
});

app.post("/room/:roomId/join", (req, res) => {
  const { roomId } = req.params;
  const { name, playerId } = req.body || {};
  const room = rooms.get(roomId);

  if (!room) return res.status(404).json({ error: "Room not found" });
  if (!name || !playerId) return res.status(400).json({ error: "Missing name/playerId" });

  // évite doublons
  if (!room.players.find((p) => p.id === playerId)) {
    if (room.players.length >= 4) return res.status(400).json({ error: "Room full (max 4)" });
    room.players.push({ id: playerId, name: String(name).slice(0, 20) });
  }

  // si 2 joueurs mini, on peut passer en "seed" automatiquement
  if (room.players.length >= 2 && room.phase === "lobby") {
    room.phase = "seed";
    room.seedPlayerId = room.players[0].id; // le 1er arrivé est seed
  }

  res.json({ room: safeRoom(room) });
});

app.get("/room/:roomId", (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found" });
  res.json({ room: safeRoom(room) });
});

// Upload audio (webm/opus conseillé)
app.post("/room/:roomId/audio", upload.single("audio"), (req, res) => {
  const { roomId } = req.params;
  const { playerId } = req.body || {};
  const room = rooms.get(roomId);

  if (!room) return res.status(404).json({ error: "Room not found" });
  if (!playerId) return res.status(400).json({ error: "Missing playerId" });
  if (!req.file) return res.status(400).json({ error: "Missing audio file" });

  const isPlayer = room.players.some((p) => p.id === playerId);
  if (!isPlayer) return res.status(403).json({ error: "Not in room" });

  // ✅ Remplace l'audio précédent si le joueur ré-uploade (ça permet recommencer)
  room.audios.set(playerId, { mime: req.file.mimetype, buffer: req.file.buffer });

  // Logique de phase ultra simple :
  // - Seed: on attend audio du seedPlayerId
  // - Mimic: on attend audio de tous les autres joueurs (pas le seed)
  // - Results: quand tout le monde nécessaire a upload
  if (room.phase === "seed") {
    if (room.audios.has(room.seedPlayerId)) {
      room.phase = "mimic";
    }
  }

  if (room.phase === "mimic") {
    const seedId = room.seedPlayerId;

    // ✅ On n'exige pas une "tentative" du seed en mimic
    const nonSeedPlayers = room.players.filter((p) => p.id !== seedId);

    // Cas sécurité: si pas de non-seed (ex: room bizarre), on bloque pas
    const allNonSeedHaveAudio =
      nonSeedPlayers.length === 0 || nonSeedPlayers.every((p) => room.audios.has(p.id));

    if (allNonSeedHaveAudio) room.phase = "results";
  }

  res.json({
    ok: true,
    audioUrl: `/room/${roomId}/audio/${playerId}`,
    room: safeRoom(room),
  });
});

app.get("/room/:roomId/audio/:playerId", (req, res) => {
  const { roomId, playerId } = req.params;
  const room = rooms.get(roomId);
  if (!room) return res.status(404).send("Room not found");
  const audio = room.audios.get(playerId);
  if (!audio) return res.status(404).send("Audio not found");

  res.setHeader("Content-Type", audio.mime || "application/octet-stream");
  res.send(audio.buffer);
});

// Reset room (optionnel mais pratique)
app.post("/room/:roomId/reset", (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found" });
  room.phase = "lobby";
  room.seedPlayerId = null;
  room.audios.clear();
  // garde les players
  res.json({ room: safeRoom(room) });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("API listening on", PORT));
