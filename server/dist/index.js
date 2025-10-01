"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const ws_1 = require("ws");
const crypto_1 = require("crypto");
const PORT = process.env.PORT ? Number(process.env.PORT) : 3001;
const wss = new ws_1.WebSocketServer({ port: PORT });
/** Keep track of everyone connected */
const sockets = new Set();
wss.on("connection", (ws) => {
    console.log("🔌 Client connected");
    sockets.add(ws);
    ws.on("message", (raw) => {
        try {
            const packet = JSON.parse(raw.toString());
            if (packet.type === "message") {
                /** build the broadcast packet */
                const msg = {
                    type: "message",
                    id: (0, crypto_1.randomUUID)(),
                    user: "anon", // later we’ll use real nicknames
                    text: packet.text,
                    ts: Date.now(),
                };
                /** send to everyone (including the sender) */
                sockets.forEach((sock) => sock.send(JSON.stringify(msg)));
            }
        }
        catch (err) {
            console.error("Bad JSON from client:", err);
        }
    });
    ws.on("close", () => {
        sockets.delete(ws);
        console.log("❌ Client disconnected");
    });
    /** optional: greet the new client */
    ws.send(JSON.stringify({ type: "welcome", id: (0, crypto_1.randomUUID)() }));
});
console.log(`🛡️  WebSocket server running on ws://localhost:${PORT}`);
