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

// rooms en mémoire
const rooms = new Map();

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
  rooms.set(roomId, {
    createdAt: Date.now(),
    phase: "lobby",
    seedPlayerId: null,
    players: [],
    audios: new Map(),
  });
  res.json({ roomId });
});

app.post("/room/:roomId/join", (req, res) => {
  const { roomId } = req.params;
  const { name, playerId } = req.body;
  const room = rooms.get(roomId);

  if (!room) return res.status(404).json({ error: "Room not found" });

  if (!room.players.find(p => p.id === playerId)) {
    room.players.push({ id: playerId, name });
  }

  if (room.players.length >= 2 && room.phase === "lobby") {
    room.phase = "seed";
    room.seedPlayerId = room.players[0].id;
  }

  res.json({ room: safeRoom(room) });
});

app.get("/room/:roomId", (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found" });
  res.json({ room: safeRoom(room) });
});

app.post("/room/:roomId/audio", upload.single("audio"), (req, res) => {
  const room = rooms.get(req.params.roomId);
  const { playerId } = req.body;

  if (!room) return res.status(404).json({ error: "Room not found" });

  room.audios.set(playerId, {
    mime: req.file.mimetype,
    buffer: req.file.buffer,
  });

  if (room.phase === "seed" && room.audios.has(room.seedPlayerId)) {
    room.phase = "mimic";
  }

  if (room.phase === "mimic") {
    const nonSeed = room.players.filter(p => p.id !== room.seedPlayerId);
    if (nonSeed.every(p => room.audios.has(p.id))) {
      room.phase = "results";
    }
  }

  res.json({ room: safeRoom(room) });
});

app.get("/room/:roomId/audio/:playerId", (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).send("Room not found");

  const audio = room.audios.get(req.params.playerId);
  if (!audio) return res.status(404).send("Audio not found");

  res.setHeader("Content-Type", audio.mime);
  res.send(audio.buffer);
});

app.post("/room/:roomId/reset", (req, res) => {
  const room = rooms.get(req.params.roomId);
  room.phase = "lobby";
  room.seedPlayerId = null;
  room.audios.clear();
  res.json({ room: safeRoom(room) });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("API listening on", PORT));
