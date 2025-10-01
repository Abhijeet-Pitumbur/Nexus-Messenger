// server/src/index.ts

/**
 * Nexus Messenger — WebSocket server.
 *
 * @overview
 * Hosts the real-time transport for chat features: messaging, presence, typing
 * indicators, chat selection, read receipts, and sidebar refresh. Redis is used
 * for persistence and derived metadata. HTTP endpoints are implemented in
 * `server/src/http.ts` and share the same process for simplicity.
 *
 * @responsibilities
 * - Authenticate WebSocket connections using a JWT provided as the subprotocol.
 * - Track:
 *   • all active sockets for global presence and multi-device fan-out,
 *   • sockets currently viewing a given chat for targeted broadcasts,
 *   • Redis data structures for messages, user chat lists, and read watermarks.
 * - Handle client actions: `"viewChat"`, `"message"`, `"typing"`, `"readMessage"`.
 * - Emit server packets: `"chatMessages"`, `"message"`, `"typing"`, `"readReceipt"`,
 *   `"chats"`, `"onlineUsers"`, `"chatDeleted"`, `"groupMembers"`.
 *
 * @concurrency
 * Each WebSocket is processed on the Node.js event loop with awaited Redis I/O.
 * Broadcasts are limited to sockets subscribed to the affected chat.
 */

import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { WebSocketServer } from 'ws';
import 'dotenv/config';
import jwt from 'jsonwebtoken';
// The HTTP server and Redis client are co-located in this process.
// eslint-disable-next-line import/no-unresolved
import { httpServer } from './http';
// eslint-disable-next-line import/no-unresolved
import { connectRedis, redis } from './redis';
import { ClientPacket, ServerPacket, ChatInfo } from '../../shared/types';

/** WebSocket type augmented with the authenticated user's identity. */
type WS = WebSocket & { user?: { id: string; username: string } };

/** TCP port for the WebSocket server. */
const WEBSOCKET_PORT = Number(process.env.WEBSOCKET_PORT || 3001);

/** JWT secret for WebSocket authentication. */
const JWT_SECRET = process.env.JWT_SECRET || '2e3bd7daa79437eb817d69432cadf8ab';

/* ─────────────────────────── Redis bootstrap ─────────────────────────────── */

/**
 * Establish the Redis connection during process startup.
 * Terminates the process if the connection cannot be opened.
 */
(async () => {
    try {
        await connectRedis();
    } catch (error) {
        console.error('Failed to connect to Redis at startup: ', error);
        process.exit(1);
    }
})();

/* ───────────────────────────── Global state ──────────────────────────────── */

/**
 * Set of all active sockets across all users.
 * Used for presence snapshots and per-user fan-out to multiple devices.
 */
export const allSockets = new Set<WS>();

/**
 * Mapping: chat key → set of sockets currently viewing that chat.
 * A socket is added on `"viewChat"` and removed on socket close.
 */
const chatSockets = new Map<string, Set<WS>>();

/* ─────────────────────────── WebSocket bootstrap ─────────────────────────── */

/** Authenticated WebSocket server instance. */
const socketServer = new WebSocketServer({ port: WEBSOCKET_PORT });

/**
 * Handle a new WebSocket connection.
 *
 * @flow
 * 1) Validate the JWT supplied as the WebSocket subprotocol.
 * 2) Add the socket to presence and push initial state:
 *    `"welcome"`, `"onlineUsers"`, and `"chats"`.
 * 3) Register per-socket handlers for client packets.
 */
socketServer.on('connection', async (rawSocket, request) => {
    const socket = rawSocket as WS;

    /* -------------------------------- Authentication ------------------------ */

    // JWT is supplied as the WebSocket subprotocol.
    const protocol = request.headers['sec-websocket-protocol'];
    const token = Array.isArray(protocol) ? protocol[0] : protocol;
    if (!token) {
        socket.close(4001, 'Authentication required');
        return;
    }

    let tokenPayload: { subject: string; username: string };
    try {
        tokenPayload = jwt.verify(token, JWT_SECRET) as { subject: string; username: string };
    } catch {
        socket.close(4002, 'Invalid token');
        return;
    }

    socket.user = { id: tokenPayload.subject, username: tokenPayload.username };

    /* -------------------------------- Post-login ---------------------------- */

    // Track presence and push immediate initial state.
    allSockets.add(socket);
    broadcastListOfOnlineUsers();
    await broadcastListOfChats(socket.user.id, socket.user.username);

    socket.send(JSON.stringify({ type: 'welcome', id: randomUUID() } satisfies ServerPacket));

    /* ---------------------------- Client messages --------------------------- */

    /**
     * Process client actions:
     * - `"viewChat"`:
     *     Join the chat's viewer set, send history, replay other participant's
     *     read watermark for DMs, and ensure the chat exists in sidebars without
     *     bumping recency.
     * - `"message"`:
     *     Persist the message, update sidebar recency for participants, and
     *     broadcast to viewers.
     * - `"readMessage"`:
     *     Store the caller's watermark and notify other participant(s).
     * - `"typing"`:
     *     Relay typing state to other viewers of the chat.
     */
    socket.on('message', async (rawData) => {
        let packet: ClientPacket;
        try {
            packet = JSON.parse(rawData.toString());
        } catch {
            // Ignore malformed payloads to protect the event loop.
            return;
        }

        const { type, chat } = packet;

        switch (type) {
            /* ──────────────────────────── VIEW CHAT ──────────────────────────── */
            case 'viewChat': {
                if (!socket.user) return;
                if (!(await requireChatMembershipOrClose(socket, chat))) return;

                // Add the socket to the chat's targeted broadcast set.
                if (!chatSockets.has(chat)) chatSockets.set(chat, new Set());
                chatSockets.get(chat)!.add(socket);

                // Send stored messages oldest-first (empty array is acceptable for new chats).
                const messages = await redis.lRange(chat, 0, -1); // newest-first
                socket.send(
                    JSON.stringify({
                        type: 'chatMessages',
                        chat,
                        messages: messages.reverse(), // chronological order
                    } satisfies ServerPacket),
                );

                // For DMs, replay the other participant's last-read watermark.
                if (chat.startsWith('dm:')) {
                    const [, a, b] = chat.split(':');
                    const myUsername = socket.user.username;
                    const theirUsername = a === myUsername ? b : a;

                    const theirUserId = await redis.get(`username:${theirUsername.toLowerCase()}`);
                    const theirLastRead = theirUserId
                        ? await redis.hGet(`read:${chat}`, theirUserId)
                        : null;

                    if (theirLastRead) {
                        socket.send(
                            JSON.stringify({
                                type: 'readReceipt',
                                chat,
                                timestamp: Number(theirLastRead),
                            } satisfies ServerPacket),
                        );
                    }
                }

                // Ensure the chat exists in sidebars without changing recency.
                if (chat.startsWith('dm:')) {
                    const [, a, b] = chat.split(':');
                    const userIdA = await redis.get(`username:${a.toLowerCase()}`);
                    const userIdB = await redis.get(`username:${b.toLowerCase()}`);

                    if (userIdA && userIdB) {
                        const myUserId = socket.user.id;
                        const theirUserId = myUserId === userIdA ? userIdB : userIdA;
                        const score = await getLatestActivityTimestamp(chat);

                        const myChats = await redis.zScore(`userChats:${myUserId}`, chat);
                        if (myChats === null) {
                            await redis.zAdd(`userChats:${myUserId}`, { score, value: chat });
                            await broadcastListOfChats(myUserId, socket.user.username);
                        }

                        const theirChats = await redis.zScore(`userChats:${theirUserId}`, chat);
                        if (theirChats === null) {
                            await redis.zAdd(`userChats:${theirUserId}`, { score, value: chat });
                            const theirUsername = a === socket.user.username ? b : a;
                            await broadcastListOfChats(theirUserId, theirUsername);
                        }
                    }
                } else if (chat.startsWith('grpCht:')) {
                    // Seed the group in the caller's sidebar when absent.
                    const myUserId = socket.user.id;
                    const score = await getLatestActivityTimestamp(chat);
                    const myChats = await redis.zScore(`userChats:${myUserId}`, chat);
                    if (myChats === null) {
                        await redis.zAdd(`userChats:${myUserId}`, { score, value: chat });
                        await broadcastListOfChats(myUserId, socket.user.username);
                    }
                }

                break;
            }

            /* ───────────────────────────── MESSAGE ────────────────────────────── */
            case 'message': {
                if (!socket.user) return;
                if (!(await requireChatMembershipOrClose(socket, chat))) return;

                const content = packet.messageContent ?? '';
                if (!content.trim()) return;
                if (content.length > 5000) {
                    return;
                }

                // Construct canonical message packet for persistence and fan-out.
                const message: ServerPacket = {
                    type: 'message',
                    id: randomUUID(),
                    chat,
                    username: socket.user.username,
                    messageContent: content,
                    timestamp: Date.now(),
                };

                // Persist newest-first and cap list length at 1000 messages.
                await redis.multi().lPush(chat, JSON.stringify(message)).lTrim(chat, 0, 999).exec();

                // Update recency for participants and push sidebars.
                if (chat.startsWith('dm:')) {
                    const [, a, b] = chat.split(':');
                    const userIdA = await redis.get(`username:${a.toLowerCase()}`);
                    const userIdB = await redis.get(`username:${b.toLowerCase()}`);

                    if (userIdA && userIdB) {
                        const myUserId = socket.user.id;
                        const theirUserId = myUserId === userIdA ? userIdB : userIdA;
                        const score = message.timestamp!;

                        await redis
                            .multi()
                            .zAdd(`userChats:${myUserId}`, { score, value: chat })
                            .zAdd(`userChats:${theirUserId}`, { score, value: chat })
                            .exec();

                        const theirUsername = socket.user.username === a ? b : a;
                        await Promise.all([
                            broadcastListOfChats(myUserId, socket.user.username),
                            broadcastListOfChats(theirUserId, theirUsername),
                        ]);
                    }
                } else if (chat.startsWith('grpCht:')) {
                    // Bump sort score for each group member.
                    const groupId = chat.slice(7);
                    const memberIds = await redis.sMembers(`grpMembers:${groupId}`);

                    const groupScorePipeline = redis.multi();
                    memberIds.forEach((memberId) =>
                        groupScorePipeline.zAdd(`userChats:${memberId}`, {
                            score: message.timestamp!,
                            value: chat,
                        }),
                    );
                    await groupScorePipeline.exec();

                    // Resolve usernames to compute per-member unread counts on the server.
                    const usernamesPipeline = redis.multi();
                    memberIds.forEach((memberId) =>
                        usernamesPipeline.hGet(`userInfo:${memberId}`, 'username'),
                    );
                    const usernames = (await usernamesPipeline.exec()) as unknown as (
                        | string
                        | null
                    )[];

                    memberIds.forEach((memberId, index) => {
                        const username = usernames[index] || '';
                        broadcastListOfChats(memberId, username);
                    });
                }

                // Fan-out to sockets currently viewing this chat.
                chatSockets.get(chat)?.forEach((socket) => socket.send(JSON.stringify(message)));
                break;
            }

            /* ─────────────────────────── READ MESSAGE ─────────────────────────── */
            case 'readMessage': {
                if (!(await requireChatMembershipOrClose(socket, chat))) return;

                if (!socket.user) return;
                const { timestamp } = packet;
                if (!timestamp) return;

                // Store the caller's read watermark for the chat.
                await redis.hSet(`read:${chat}`, { [socket.user.id]: timestamp });

                // DM: notify the other participant and refresh the caller's sidebar.
                if (chat.startsWith('dm:')) {
                    const readReceipt: ServerPacket = { type: 'readReceipt', chat, timestamp };
                    chatSockets.get(chat)?.forEach((s) => {
                        if (s.user?.id !== socket.user!.id) s.send(JSON.stringify(readReceipt));
                    });
                    await broadcastListOfChats(socket.user.id, socket.user.username);
                    return;
                }

                // Group: compute min(lastRead of others) and send tailored receipts.
                if (chat.startsWith('grpCht:')) {
                    const groupId = chat.slice(7);
                    const memberIds = await redis.sMembers(`grpMembers:${groupId}`);

                    const readMessages = await redis.hGetAll(`read:${chat}`);
                    const lastRead: Record<string, number> = {};
                    for (const [userId, timestamp] of Object.entries(readMessages)) {
                        lastRead[userId] = Number(timestamp) || 0;
                    }

                    // For each member, compute the minimum watermark of all *other* members.
                    const minExcept = (userId: string) => {
                        const others = memberIds.filter((id) => id !== userId);
                        if (others.length === 0) return 0;
                        const values = others.map((id) => lastRead[id] ?? 0);
                        return Math.min(...values);
                    };

                    for (const memberId of memberIds) {
                        const minTimestamp = minExcept(memberId);

                        // Skip when there is nothing meaningful to report.
                        if (!Number.isFinite(minTimestamp) || minTimestamp <= 0) continue;

                        const readReceipt: ServerPacket = {
                            type: 'readReceipt',
                            chat,
                            timestamp: minTimestamp,
                        };
                        chatSockets.get(chat)?.forEach((socket) => {
                            if (socket.user?.id === memberId) {
                                socket.send(JSON.stringify(readReceipt));
                            }
                        });
                    }

                    await broadcastListOfChats(socket.user.id, socket.user.username);
                }
                break;
            }

            /* ─────────────────────────────── TYPING ───────────────────────────── */
            case 'typing': {
                if (!(await requireChatMembershipOrClose(socket, chat))) return;

                if (!socket.user) return;

                // Relay typing state to other viewers of the chat.
                const typing: ServerPacket = {
                    type: 'typing',
                    chat,
                    username: socket.user.username,
                    isTyping: packet.isTyping!,
                };

                // Broadcast to everyone else viewing the chat.
                chatSockets.get(chat)?.forEach((s) => {
                    if (s !== socket) s.send(JSON.stringify(typing));
                });
                break;
            }
        }
    });

    /* ---------------------------------- Cleanup ------------------------------ */

    /**
     * On socket close:
     * - Remove the socket from presence and chat viewer sets.
     * - Broadcast an updated presence snapshot.
     * - If this was the user's last socket, persist a "last seen" timestamp.
     */
    socket.on('close', async () => {
        allSockets.delete(socket);
        for (const set of chatSockets.values()) set.delete(socket);

        broadcastListOfOnlineUsers();

        // Record last-seen only if this was the user's final live socket.
        if (socket.user) {
            const stillOnline = Array.from(allSockets).some((s) => s.user?.id === socket.user!.id);
            if (!stillOnline) {
                await redis.set(`lastSeen:${socket.user.id}`, String(Date.now()));
            }
        }
    });
});

/* ───────────────────────── Sidebar helpers (Redis) ───────────────────────── */

/**
 * Build the sidebar list of chats for a user.
 *
 * @source-of-truth
 * - Reads `userChats:<userId>` (sorted set; score = latest activity timestamp).
 * - Derives display metadata per chat: display name, unread count, latest
 *   message preview, and profile image URL (DM or group).
 *
 * @param userId   Authenticated user's ID.
 * @param username Authenticated user's display name (from JWT).
 * @returns        Array of `ChatInfo` ordered by latest activity (descending).
 */
export async function getListOfChats(userId: string, username: string): Promise<ChatInfo[]> {
    // Load this user's chats sorted by last activity (descending).
    const chats = await redis.zRangeWithScores(`userChats:${userId}`, 0, -1, { REV: true });

    const sidebarChats: ChatInfo[] = [];

    // Derive display data for each chat using targeted Redis lookups.
    for (const { value: chat, score: latestActivity } of chats) {
        const isGroup = chat.startsWith('grpCht:');

        // Resolve display name.
        let name: string;
        if (isGroup) {
            const groupId = chat.slice(7);
            name = (await redis.hGet(`grpInfo:${groupId}`, 'name')) ?? 'Unknown';
        } else {
            const [, a, b] = chat.split(':'); // dm:<UsernameA>:<UsernameB>
            name = a === username ? b : a;
        }

        // Compute unread count relative to the user's last-read watermark.
        const lastRead = Number((await redis.hGet(`read:${chat}`, userId)) || 0);
        const rawMessages = await redis.lRange(chat, 0, -1); // newest-first
        const unreadMessages = rawMessages.reduce((count, json) => {
            const message = JSON.parse(json) as { timestamp: number; username: string };
            return message.username !== username && message.timestamp > lastRead
                ? count + 1
                : count;
        }, 0);

        // Extract latest message for sidebar preview.
        let latestMessage: ChatInfo['latestMessage'] | undefined;
        if (rawMessages.length > 0) {
            const { username, messageContent, timestamp, fileAttachment } = JSON.parse(
                rawMessages[0],
            );
            let previewText = messageContent;
            if (!previewText && fileAttachment)
                previewText = `${fileAttachment.fileName || 'File attachment'}`;
            latestMessage = { username, messageContent: previewText, timestamp };
        }

        // Resolve profile picture URL (group or DM).
        let profilePictureUrl: string | undefined;

        if (isGroup) {
            const groupId = chat.slice(7);
            name = (await redis.hGet(`grpInfo:${groupId}`, 'name')) ?? 'Unknown';
            const groupPicture = await redis.hGet(`grpInfo:${groupId}`, 'groupPictureUrl');
            if (groupPicture) profilePictureUrl = groupPicture;
        } else {
            const [, a, b] = chat.split(':');
            name = a === username ? b : a;
            const theirName = name;
            const theirUserId = await redis.get(`username:${theirName.toLowerCase()}`);
            if (theirUserId) {
                const profilePicture = await redis.hGet(
                    `userInfo:${theirUserId}`,
                    'profilePictureUrl',
                );
                if (profilePicture) profilePictureUrl = profilePicture;
            }
        }

        sidebarChats.push({
            chat,
            name,
            latestActivity,
            isGroup: isGroup ? true : undefined,
            unreadMessagesCount: unreadMessages || undefined,
            latestMessage,
            profilePictureUrl,
        });
    }

    return sidebarChats;
}

/**
 * Send an updated sidebar to all active sockets owned by a user.
 *
 * @param userId   User ID whose devices must be refreshed.
 * @param username Username of the same user (required for unread computation).
 */
export async function broadcastListOfChats(userId: string, username: string) {
    const chats = await getListOfChats(userId, username);
    const packet: ServerPacket = { type: 'chats', chats };
    allSockets.forEach((socket) => {
        if (socket.user?.id === userId) socket.send(JSON.stringify(packet));
    });
}

/**
 * Broadcast a packet to all sockets currently viewing a specific chat.
 *
 * @param chat   Chat key to target.
 * @param packet Packet to send.
 */
export function sendToChatViewers(chat: string, packet: ServerPacket) {
    const sockets = chatSockets.get(chat);
    if (!sockets) return;
    const json = JSON.stringify(packet);
    sockets.forEach((socket) => socket.send(json));
}

/**
 * Determine the timestamp used as the initial recency score when first inserting
 * a chat into a user's sidebar.
 *
 * @logic
 * - If the chat has messages, use the latest message timestamp.
 * - If a group has no messages, use its creation timestamp.
 * - If a DM has no messages, use the current time.
 *
 * @param chat Chat key (`"dm:*"` or `"grpCht:*"`).
 * @returns    Epoch milliseconds used as the initial score.
 */
async function getLatestActivityTimestamp(chat: string): Promise<number> {
    const latestMessage = await redis.lIndex(chat, 0); // newest message at head
    if (latestMessage) {
        const { timestamp } = JSON.parse(latestMessage) as { timestamp: number };
        return timestamp;
    }
    if (chat.startsWith('grpCht:')) {
        const groupId = chat.slice(7);
        const createdTimestamp =
            Number(await redis.hGet(`grpInfo:${groupId}`, 'createdTimestamp')) || 0;
        return createdTimestamp;
    }
    // DM with no messages → use current time.
    return Date.now();
}

/**
 * Broadcast a snapshot of online usernames to all connected sockets.
 * Each username appears once even if multiple devices are connected.
 */
function broadcastListOfOnlineUsers() {
    const users = Array.from(
        new Set(
            Array.from(allSockets)
                .map((socket) => socket.user?.username)
                .filter((username): username is string => !!username),
        ),
    );
    const packet: ServerPacket = { type: 'onlineUsers', users };
    allSockets.forEach((socket) => socket.send(JSON.stringify(packet)));
}

/**
 * Validate that the socket's authenticated user is a member of the target chat.
 * Closes the socket with policy error (1008) on unauthorized access.
 *
 * @param socket Authenticated socket.
 * @param chat   Chat key.
 * @returns      `true` when authorized; `false` otherwise (socket closed).
 */
async function requireChatMembershipOrClose(socket: WS, chat: string): Promise<boolean> {
    if (!socket.user) return false;

    let isMember = false;

    if (typeof chat === 'string' && chat.startsWith('dm:')) {
        // dm:<UsernameA>:<UsernameB>
        if (chat.split(':').length === 3) {
            const [, a, b] = chat.split(':');
            const [userIdA, userIdB] = await Promise.all([
                redis.get(`username:${a.toLowerCase()}`),
                redis.get(`username:${b.toLowerCase()}`),
            ]);
            // Treat unknown participants as a non-existent chat.
            isMember = Boolean(
                userIdA && userIdB && (socket.user.id === userIdA || socket.user.id === userIdB),
            );
        }
    } else if (typeof chat === 'string' && chat.startsWith('grpCht:')) {
        // grpCht:<uuid>
        const groupId = chat.slice(7);
        isMember = Boolean(await redis.sIsMember(`grpMembers:${groupId}`, socket.user.id));
    } else {
        isMember = false; // invalid chat key
    }

    if (!isMember) {
        // Policy violation: attempted access to a chat the user does not belong to.
        try {
            socket.close(1008, 'Unauthorized access');
        } catch {
            // Best-effort close.
        }
        return false;
    }
    return true;
}

/* ─────────────────────────── HTTP server startup ─────────────────────────── */

/**
 * Start the co-located HTTP server and log service addresses.
 * Emits the REST API URL, WebSocket endpoint, and the client app URL.
 */
if (httpServer && typeof httpServer.listen === 'function') {
    const HTTP_PORT = Number(process.env.HTTP_PORT || 3000);
    const CLIENT_APP_URL = process.env.CLIENT_APP_URL || 'http://localhost:5173';
    httpServer.listen(HTTP_PORT, () => {
        console.log('');
        console.log(`WebSocket server listening on: ws://localhost:${WEBSOCKET_PORT}`);
        console.log(`HTTP server listening on: http://localhost:${HTTP_PORT}`);
        console.log('');
        console.log(`➜  Nexus Messenger web app available at: ${CLIENT_APP_URL}`);
        console.log('');
    });
}
