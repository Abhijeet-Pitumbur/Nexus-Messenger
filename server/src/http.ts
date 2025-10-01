// server/src/http.ts

/**
 * Nexus Messenger — HTTP API.
 *
 * @overview
 * Hosts non–real-time operations for authentication, chat metadata lookups, group
 * administration, AI message autocompletion, and upload flows for user and group
 * images as well as file attachments (via Cloudflare R2 / S3-compatible API).
 * Real-time messaging and presence are handled by the WebSocket server
 * in `server/src/index.ts`.
 *
 * @endpoints
 * CORS
 *   OPTIONS *                                   Preflight handler.
 *
 * Authentication
 *   POST /create-account                        Create a user and return a JWT.
 *   POST /sign-in                               Authenticate and return a JWT.
 *
 * Chat metadata
 *   GET  /get-chats                             Return sidebar metadata for the caller (JWT).
 *   GET  /get-user-status?username=<name>       Return online/last-seen for a username.
 *   GET  /get-group-members?chat=grpCht:<uuid>  Return usernames of members in a group (JWT).
 *   GET  /get-profile-picture?username=<name>   Return profile picture URL for a username.
 *   GET  /get-ai-autocompletion-settings        Return AI autocomplete setting (JWT).
 *
 * Groups
 *   POST /create-group                          Create a group chat (JWT).
 *   POST /leave-group                           Leave a group chat (JWT).
 *
 * AI
 *   POST /ai-autocomplete                       Return a short inline completion (JWT).
 *   POST /set-ai-autocompletion-settings        Persist AI autocomplete setting (JWT).
 *
 * Profile images (Cloudflare R2)
 *   POST /start-profile-picture-upload          Create presigned PUT URL (JWT).
 *   POST /commit-profile-picture-upload         Persist uploaded profile picture (JWT).
 *   POST /start-group-picture-upload            Create presigned PUT URL for a group (JWT).
 *   POST /commit-group-picture-upload           Persist uploaded group picture (JWT).
 *
 * File attachments (Cloudflare R2)
 *   POST /start-file-attachment-upload          Create presigned PUT URL (JWT).
 *   POST /commit-file-attachment-upload         Create/broadcast attachment message (JWT).
 *
 * Direct messages (maintenance)
 *   POST /delete-chat                           Delete a DM thread for all participants (JWT).
 *
 * @conventions
 * - All JSON responses use `application/json` and include permissive CORS headers
 *   derived from `CORS_ORIGIN`.
 * - Timestamps are epoch milliseconds.
 * - Authentication uses a JWT signed with `JWT_SECRET` in the `Authorization` header.
 */

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import OpenAI from 'openai';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ServerPacket } from '../../shared/types';
// eslint-disable-next-line import/no-unresolved
import { getListOfChats, broadcastListOfChats, sendToChatViewers, allSockets } from './index';
// eslint-disable-next-line import/no-unresolved
import { redis } from './redis';
// eslint-disable-next-line import/no-unresolved
import { buildAutocompletePrompt } from './ai/autocompletePrompt';

/* ────────────────────────────────────────────────────────────────────────────
 * Configuration and singletons
 * ────────────────────────────────────────────────────────────────────────────
 */

/** JWT payload shape used in this service. */
type JwtPayload = { subject: string; username: string };

/** Request body shape for file-attachment presign. */
type StartFileAttachmentUpload = {
    chat: string;
    fileName: string;
    contentType: string;
    sizeInBytes: number;
};

/** Request body shape for file-attachment commit. */
type CommitFileAttachmentUpload = {
    chat: string;
    fileName: string;
    contentType: string;
    sizeInBytes: number;
    objectKey: string;
    publicUrl?: string;
};

/**
 * Secret used to sign and verify JWTs.
 * For production, provide via configuration and rotate as needed.
 */
const JWT_SECRET = process.env.JWT_SECRET || '2e3bd7daa79437eb817d69432cadf8ab';

/** BCrypt cost factor for password hashing. */
const BCRYPT_COST = 12;

/** Allowed CORS origin for browser clients. */
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

/**
 * Cloudflare R2 (S3-compatible) client. Endpoint uses the R2 account ID; region is "auto".
 * Credentials must be provided via environment variables.
 */
const r2Client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    },
});

/** R2 bucket name and public base URL (without trailing slash). */
const R2_BUCKET = process.env.R2_BUCKET || '';
const R2_PUBLIC_BASE_URL = (process.env.R2_PUBLIC_BASE_URL || '').replace(/\/+$/, '');

/** OpenAI client for message autocompletion. */
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || '' });

/**
 * Per-user cooldown map for autocompletion requests.
 * Keys: user ID → value: timestamp of last accepted request.
 */
const lastAutocompleteTimestamp = new Map<string, number>();

/* ────────────────────────────────────────────────────────────────────────────
 * HTTP server
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Single Node HTTP server handling:
 * - CORS preflight
 * - Authentication
 * - Chat metadata and group management
 * - AI autocompletion
 * - Cloudflare R2 upload flows
 *
 * Routing is implemented via method and URL checks.
 */
export const httpServer = http.createServer(async (request, response) => {
    /* ------------------------------- CORS preflight ------------------------- */

    // Respond to OPTIONS with permissive CORS for local development and testing.
    if (request.method === 'OPTIONS') {
        response.writeHead(204, {
            'Access-Control-Allow-Origin': CORS_ORIGIN,
            'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Max-Age': '86400',
        });
        return response.end();
    }

    /* ──────────────────────────── Chat and metadata ──────────────────────── */

    /**
     * GET /get-chats
     *
     * @description
     * Returns the caller's sidebar metadata (`ChatInfo[]`) sorted by latest activity.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { chats: ChatInfo[] }
     * - 401 when the token is missing or invalid
     */
    if (request.method === 'GET' && request.url === '/get-chats') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const chats = await getListOfChats(tokenPayload.subject, tokenPayload.username);
        return jsonOk(response, { chats });
    }

    /**
     * GET /get-user-status?username=<name>
     *
     * @description
     * Returns presence information for a username. A user is online if any active
     * WebSocket belongs to that user's ID. When offline, returns most recent last-seen.
     *
     * @auth
     * Not required.
     *
     * @responses
     * - 200 { username, isOnline: boolean, lastSeen?: number }
     * - 400 when username is missing
     * - 404 when username is unknown
     */
    if (request.method === 'GET' && request.url?.startsWith('/get-user-status')) {
        const url = new URL(request.url, 'http://localhost');
        const query = url.searchParams.get('username') || '';
        if (!query) return jsonError(response, 'Username required');

        // Resolve user ID via case-insensitive index; return 404 if unknown.
        const userId = await redis.get(`username:${query.toLowerCase()}`);
        if (!userId) return jsonError(response, 'Username not found', 404);

        // Fetch canonical display casing.
        const username = (await redis.hGet(`userInfo:${userId}`, 'username')) || query;

        // Online if any active socket is associated with the user ID.
        const online = Array.from(allSockets).some((socket) => socket.user?.id === userId);
        if (online) return jsonOk(response, { username, isOnline: true });

        const lastSeenTimestamp = Number((await redis.get(`lastSeen:${userId}`)) || 0);
        return jsonOk(response, {
            username,
            isOnline: false,
            lastSeen: lastSeenTimestamp || undefined,
        });
    }

    /**
     * GET /get-group-members?chat=grpCht:<uuid>
     *
     * @description
     * Returns the usernames of all members in the specified group chat.
     * Caller must be a current member.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { members: string[] }
     * - 400 when `chat` is missing or is not a group key
     * - 401 when token is missing/invalid
     * - 403 when caller is not a member
     */
    if (request.method === 'GET' && request.url?.startsWith('/get-group-members')) {
        const url = new URL(request.url, 'http://localhost');
        const chat = url.searchParams.get('chat') || '';
        if (!chat.startsWith('grpCht:')) return jsonError(response, 'Must be a group chat');

        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: { subject: string; username: string };
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as {
                subject: string;
                username: string;
            };
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const groupId = chat.slice(7);

        // Enforce membership before disclosing the member list.
        const isMember = await redis.sIsMember(`grpMembers:${groupId}`, tokenPayload.subject);
        if (!isMember) {
            return jsonError(response, 'Not a member of this chat', 403);
        }

        const memberIds = await redis.sMembers(`grpMembers:${groupId}`);
        if (memberIds.length === 0) return jsonOk(response, { members: [] });

        // Resolve user IDs to usernames via a pipeline for efficiency.
        const usernamesPipeline = redis.multi();
        memberIds.forEach((memberId) => usernamesPipeline.hGet(`userInfo:${memberId}`, 'username'));
        const members = (await usernamesPipeline.exec()) as unknown as (string | null)[];

        return jsonOk(response, { members: members.filter(Boolean) as string[] });
    }

    /**
     * GET /get-profile-picture?username=<name>
     *
     * @description
     * Returns the profile picture URL for a username when available.
     * Returns an empty string when no picture is stored.
     *
     * @auth
     * Not required.
     *
     * @responses
     * - 200 { username, url: string }
     * - 400 when username is missing
     * - 404 when username is unknown
     */
    if (request.method === 'GET' && request.url?.startsWith('/get-profile-picture')) {
        const url = new URL(request.url, 'http://localhost');
        const username = url.searchParams.get('username') || '';
        if (!username) return jsonError(response, 'Username required');

        const userId = await redis.get(`username:${username.toLowerCase()}`);
        if (!userId) return jsonError(response, 'Username not found', 404);

        const profilePictureUrl = await redis.hGet(`userInfo:${userId}`, 'profilePictureUrl');
        return jsonOk(response, { username, url: profilePictureUrl || '' });
    }

    /**
     * GET /get-ai-autocompletion-settings
     *
     * @description
     * Returns { aiAutocompletionEnabled?: boolean }. Key is omitted if never set.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     */
    if (request.method === 'GET' && request.url === '/get-ai-autocompletion-settings') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }
        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }
        const rawData = await redis.hGet(
            `userInfo:${tokenPayload.subject}`,
            'aiAutocompletionEnabled',
        );
        if (rawData === 'true') return jsonOk(response, { aiAutocompletionEnabled: true });
        if (rawData === 'false') return jsonOk(response, { aiAutocompletionEnabled: false });
        return jsonOk(response, {}); // Omitted when not set; client defaults to enabled.
    }

    /* ────────────────────────────── Authentication ────────────────────────── */

    // All routes below expect POST with a JSON body. Reject other methods.
    if (request.method !== 'POST') return jsonError(response, 'Method not allowed', 405);

    // Aggregate request body as JSON; respond with 400 on parse errors.
    const buffers: Buffer[] = [];
    for await (const chunk of request) buffers.push(chunk);
    let body: Record<string, unknown>;
    try {
        body = JSON.parse(Buffer.concat(buffers).toString());
    } catch {
        return jsonError(response, 'Invalid JSON');
    }

    /**
     * POST /create-account
     *
     * @body
     * { username: string, password: string }
     *
     * @description
     * Creates a new user, stores a bcrypt password hash, and returns a signed
     * JWT valid for 7 days. Usernames must start with a letter. Lookup is
     * case-insensitive; display casing is preserved.
     *
     * @responses
     * - 200 { token: string }
     * - 400 on validation errors
     * - 409 if username is already taken
     */
    if (request.url === '/create-account') {
        const { username, password } = body as { username?: string; password?: string };
        if (!username || !password) return jsonError(response, 'Username and password required');

        if (username.length < 3) {
            return jsonError(response, 'Your username must be at least 3 characters');
        }

        if (username.length > 10) {
            return jsonError(response, 'Your username cannot be more than 10 characters');
        }

        if (!/^[A-Za-z]/.test(username)) {
            return jsonError(response, 'Your username must start with a letter');
        }

        if (!/^[A-Za-z0-9]+$/.test(username)) {
            return jsonError(response, 'Your username must contain only letters and numbers');
        }

        const usernameKey = `username:${username.toLowerCase()}`;
        if (await redis.exists(usernameKey))
            return jsonError(response, 'This username is already taken', 409);

        if (password.length < 6) {
            return jsonError(response, 'Your password must be at least 6 characters');
        }

        if (password.length > 100) {
            return jsonError(response, 'Your password cannot be more than 100 characters');
        }

        const userId = randomUUID();
        const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

        await redis
            .multi()
            .hSet(`userInfo:${userId}`, { passwordHash, username })
            .set(usernameKey, userId)
            .exec();

        const token = jwt.sign({ subject: userId, username }, JWT_SECRET, { expiresIn: '7d' });
        return jsonOk(response, { token });
    }

    /**
     * POST /sign-in
     *
     * @body
     * { username: string, password: string }
     *
     * @description
     * Authenticates a user by verifying the bcrypt hash and returns a signed
     * JWT valid for 7 days. Username lookup is case-insensitive; token uses the
     * stored display casing.
     *
     * @responses
     * - 200 { token: string }
     * - 401 on unknown username or wrong password
     */
    if (request.url === '/sign-in') {
        const { username, password } = body as { username?: string; password?: string };
        if (!username || !password) return jsonError(response, 'Username and password required');

        const userId = username ? await redis.get(`username:${username.toLowerCase()}`) : null;
        if (!userId) return jsonError(response, 'This username does not exist', 401);

        // Pull canonical display name and password hash from Redis.
        const { passwordHash, username: storedUsername } = (await redis.hGetAll(
            `userInfo:${userId}`,
        )) as { passwordHash: string; username: string };

        const passwordOk = await bcrypt.compare(password || '', passwordHash);
        if (!passwordOk) return jsonError(response, 'Wrong password', 401);

        // Use stored display name in the token.
        const token = jwt.sign(
            { subject: userId, username: storedUsername || username },
            JWT_SECRET,
            { expiresIn: '7d' },
        );
        return jsonOk(response, { token });
    }

    /* ────────────────────────────────── Groups ────────────────────────────── */

    /**
     * POST /create-group
     *
     * @body
     * { name: string, members: string[] }  // `members` excludes the creator.
     *
     * @description
     * Creates a group chat with the specified name and members. All usernames
     * must exist. Each member receives the chat in the sidebar with the group
     * creation timestamp as the initial score. Any online member receives an
     * immediate sidebar refresh.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { chat: "grpCht:<uuid>" }
     * - 400 on validation errors
     * - 401 on missing/invalid token
     * - 404 if any username does not exist
     */
    if (request.url === '/create-group') {
        const { name, members } = body as { name?: string; members?: string[] };

        if (!name || !Array.isArray(members) || members.length < 2) {
            return jsonError(response, 'Group name and members required');
        }

        if (name.length < 3) {
            return jsonError(response, 'The group name must be at least 3 characters');
        }

        if (name.length > 25) {
            return jsonError(response, 'The group name cannot be more than 25 characters');
        }

        if (members.length > 20) {
            return jsonError(response, 'The group cannot have more than 20 members');
        }

        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const creatorId = tokenPayload.subject;
        const creatorUsername = tokenPayload.username;

        // Prevent groups with fewer than two *other* members when creator is included.
        if (
            members.length < 3 &&
            members.some((member) => member.toLowerCase() === creatorUsername.toLowerCase())
        ) {
            return jsonError(response, 'The group must have at least 2 other members');
        }

        // Merge creator into the member set; deduplicate by display name.
        const uniqueUsernames = Array.from(new Set([...members, creatorUsername]));

        // Resolve all usernames to user IDs via a single pipeline.
        const userIdsPipeline = redis.multi();
        uniqueUsernames.forEach((username) =>
            userIdsPipeline.get(`username:${username.toLowerCase()}`),
        );
        const userIds = (await userIdsPipeline.exec()) as unknown as (string | null)[];
        if (userIds.some((userId) => !userId)) {
            return jsonError(response, 'Some of the usernames do not exist', 404);
        }
        const memberIds = userIds as string[];

        const groupId = randomUUID();
        const chat = `grpCht:${groupId}`;
        const now = Date.now();

        // Persist group metadata, membership, and seed each member's sidebar.
        const groupCreationPipeline = redis
            .multi()
            .hSet(`grpInfo:${groupId}`, { name, creatorId, createdTimestamp: now })
            .sAdd(`grpMembers:${groupId}`, memberIds);

        memberIds.forEach((memberId) =>
            groupCreationPipeline.zAdd(`userChats:${memberId}`, { score: now, value: chat }),
        );
        await groupCreationPipeline.exec();

        // Push updated sidebars to any online members.
        for (const socket of allSockets) {
            const memberId = socket.user?.id;
            if (memberId && memberIds.includes(memberId)) {
                await broadcastListOfChats(memberId, socket.user!.username);
            }
        }

        return jsonOk(response, { chat });
    }

    /* ───────────────────────────── AI autocompletion ──────────────────────── */

    /**
     * POST /ai-autocomplete
     *
     * @body
     * {
     *   chat: string,
     *   messageToComplete: string,
     *   recentMessages?: Array<{ username: string; messageContent: string; timestamp: number }>
     * }
     *
     * @description
     * Generates a short inline completion for the user's current input based on
     * recent chat context. Enforces a per-user cooldown (~1 request/second) and
     * returns an empty suggestion when throttled or when the input is too short.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { aiAutocompletion: string }  // empty string when no suggestion
     * - 400/401 on validation or authorization errors
     * - 503 when OpenAI configuration is missing
     */
    if (request.url === '/ai-autocomplete') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        if (!process.env.OPENAI_API_KEY) {
            console.warn('AI message autocompletion requires an OpenAI API key to be configured.');
            console.warn(
                'Set the necessary environment variable in server/.env, using server/.env.example as a guide.',
            );
            return jsonError(
                response,
                'AI message autocompletion is not configured on the server',
                503,
            );
        }

        const { chat, messageToComplete, recentMessages } = body as {
            chat?: string;
            messageToComplete?: string;
            recentMessages?: Array<{ username: string; messageContent: string; timestamp: number }>;
        };

        if (!chat || typeof messageToComplete !== 'string')
            return jsonError(response, 'Chat and message required');

        // Short-circuit trivial inputs.
        if (messageToComplete.trim().length < 3 || messageToComplete.trim().length > 500)
            return jsonOk(response, { aiAutocompletion: '' });

        // Per-user cooldown (~1 request/second).
        const userId = tokenPayload.subject;
        const now = Date.now();
        const lastAutocomplete = lastAutocompleteTimestamp.get(userId) || 0;
        if (now - lastAutocomplete < 1000) return jsonOk(response, { aiAutocompletion: '' });
        lastAutocompleteTimestamp.set(userId, now);

        const myUsername = tokenPayload.username;
        const others = Array.from(
            new Set((recentMessages || []).map((message) => message.username)),
        ).filter((user) => user && user !== myUsername);

        const recentMessagesLines = (recentMessages || [])
            .slice(-25)
            .map((message) => `${message.username}: ${message.messageContent}`.slice(0, 1000))
            .join('\n');

        const aiPrompt = buildAutocompletePrompt({
            myUsername,
            others,
            recentMessagesLines,
            messageToComplete,
        });

        try {
            const openaiResponse = await openai.responses.create({
                model: 'gpt-4.1',
                input: aiPrompt,
                max_output_tokens: 25,
                temperature: 0.4,
            });

            const rawAiAutocompletion = getAiAutocompletion(openaiResponse);
            const aiAutocompletion = rawAiAutocompletion
                .replace(/[\r\n]+/g, ' ')
                .replace(/^["“”']+|["“”']+$/g, '')
                .slice(0, 150);

            return jsonOk(response, { aiAutocompletion });
        } catch (error) {
            // Fail softly: log server-side and return an empty suggestion to the client.
            console.warn('Failed to generate message autocompletion using OpenAI API: ', error);
            return jsonOk(response, { aiAutocompletion: '' });
        }
    }

    /* ──────────────────────────── Profile pictures (R2) ───────────────────── */

    /**
     * POST /start-profile-picture-upload
     *
     * @body
     * { contentType: 'image/png' | 'image/jpeg' | 'image/webp' }
     *
     * @description
     * Produces a short-lived presigned PUT URL so the client can upload a
     * profile picture directly to Cloudflare R2. Returns the presigned upload
     * URL, the object key, and the eventual public URL (if configured).
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { uploadUrl: string, objectKey: string, publicUrl: string }
     * - 400/401 on validation or authorization errors
     * - 503 when R2 is not configured
     */
    if (request.url === '/start-profile-picture-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        if (
            !process.env.R2_ACCOUNT_ID ||
            !process.env.R2_ACCESS_KEY_ID ||
            !process.env.R2_SECRET_ACCESS_KEY ||
            !R2_PUBLIC_BASE_URL ||
            !R2_BUCKET
        ) {
            console.warn('Profile picture uploads require Cloudflare R2 to be configured.');
            console.warn(
                'Set the necessary environment variables in server/.env, using server/.env.example as a guide.',
            );
            return jsonError(
                response,
                'Profile picture uploads are not configured on the server',
                503,
            );
        }

        const { contentType } = body as { contentType?: string };
        if (!contentType) return jsonError(response, 'Content type required');

        if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
            return jsonError(response, 'Unsupported image type (PNG, JPEG, WEBP only)');
        }

        const fileExtension = getFileExtensionFromMime(contentType);
        const objectKey = `profile-pictures/${tokenPayload.subject}/${randomUUID()}.${fileExtension}`;

        const put = new PutObjectCommand({
            Bucket: R2_BUCKET,
            Key: objectKey,
            ContentType: contentType,
        });

        // Short-lived signed URL; clients are expected to upload immediately.
        const uploadUrl = await getSignedUrl(r2Client, put, { expiresIn: 60 });

        const publicUrl = R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${objectKey}` : '';
        return jsonOk(response, { uploadUrl, objectKey, publicUrl });
    }

    /**
     * POST /commit-profile-picture-upload
     *
     * @body
     * { objectKey: string }  // must be under "profile-pictures/<subject>/"
     *
     * @description
     * Commits a previously uploaded profile picture by persisting the object key
     * and public URL to the user's profile. Validates that the object belongs
     * to the caller's namespace. Attempts best-effort deletion of the previous
     * stored picture when present.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { ok: true, url: string }
     * - 400/401 on validation or authorization errors
     */
    if (request.url === '/commit-profile-picture-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const { objectKey } = body as { objectKey?: string };
        if (!objectKey || !objectKey.startsWith(`profile-pictures/${tokenPayload.subject}/`)) {
            return jsonError(response, 'Invalid object key');
        }

        // Retrieve any existing profile picture key for cleanup.
        const previousObjectKey =
            (await redis.hGet(`userInfo:${tokenPayload.subject}`, 'profilePictureKey')) || '';

        const url = R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${objectKey}` : '';

        await redis.hSet(`userInfo:${tokenPayload.subject}`, {
            profilePictureKey: objectKey,
            profilePictureUrl: url,
        });

        // Best-effort delete of the previous object.
        if (
            previousObjectKey &&
            previousObjectKey !== objectKey &&
            previousObjectKey.startsWith(`profile-pictures/${tokenPayload.subject}/`) &&
            R2_BUCKET
        ) {
            try {
                await r2Client.send(
                    new DeleteObjectCommand({
                        Bucket: R2_BUCKET,
                        Key: previousObjectKey,
                    }),
                );
            } catch (error) {
                // Log only; deletion failures must not block the commit.
                console.warn(
                    'Failed to delete previous profile picture from Cloudflare R2: ',
                    error,
                );
            }
        }

        return jsonOk(response, { ok: true, url });
    }

    /**
     * POST /start-group-picture-upload
     *
     * @body
     * { chat: "grpCht:<uuid>", contentType: 'image/png' | 'image/jpeg' | 'image/webp' }
     *
     * @description
     * Creates a presigned PUT URL for uploading a group picture to R2.
     * Caller must be a current member of the group.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { uploadUrl: string, objectKey: string, publicUrl: string }
     * - 400/401/403 on validation or authorization errors
     * - 503 when R2 is not configured
     */
    if (request.url === '/start-group-picture-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer '))
            return jsonError(response, 'Authentication required', 401);

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        if (
            !process.env.R2_ACCOUNT_ID ||
            !process.env.R2_ACCESS_KEY_ID ||
            !process.env.R2_SECRET_ACCESS_KEY ||
            !R2_PUBLIC_BASE_URL ||
            !R2_BUCKET
        ) {
            console.warn('Group picture uploads require Cloudflare R2 to be configured.');
            console.warn(
                'Set the necessary environment variables in server/.env, using server/.env.example as a guide.',
            );
            return jsonError(
                response,
                'Group picture uploads are not configured on the server',
                503,
            );
        }

        const { chat, contentType } = body as { chat?: string; contentType?: string };
        if (!chat?.startsWith('grpCht:')) return jsonError(response, 'Must be a group chat');
        if (!contentType) return jsonError(response, 'Content type required');

        if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
            return jsonError(response, 'Unsupported image type (PNG, JPEG, WEBP only)');
        }

        const groupId = chat.slice(7);
        // Enforce membership.
        const isMember = await redis.sIsMember(`grpMembers:${groupId}`, tokenPayload.subject);
        if (!isMember) return jsonError(response, 'Not a member of this chat', 403);

        const fileExtension = getFileExtensionFromMime(contentType!);
        const objectKey = `group-pictures/${groupId}/${randomUUID()}.${fileExtension}`;

        const put = new PutObjectCommand({
            Bucket: R2_BUCKET,
            Key: objectKey,
            ContentType: contentType,
        });

        const uploadUrl = await getSignedUrl(r2Client, put, { expiresIn: 60 });

        const publicUrl = R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${objectKey}` : '';
        return jsonOk(response, { uploadUrl, objectKey, publicUrl });
    }

    /**
     * POST /commit-group-picture-upload
     *
     * @body
     * { chat: "grpCht:<uuid>", objectKey: string } // must be under "group-pictures/<uuid>/"
     *
     * @description
     * Commits a previously uploaded group picture by persisting the object key
     * and URL in group metadata. Validates group membership and object namespace.
     * Attempts best-effort deletion of the previous group picture when present.
     * Broadcasts updated sidebars to group members.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { ok: true, url: string }
     * - 400/401/403 on validation or authorization errors
     */
    if (request.url === '/commit-group-picture-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer '))
            return jsonError(response, 'Authentication required', 401);

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const { chat, objectKey } = body as { chat?: string; objectKey?: string };
        if (!chat?.startsWith('grpCht:')) return jsonError(response, 'Must be a group chat');
        const groupId = chat.slice(7);
        if (!objectKey?.startsWith(`group-pictures/${groupId}/`)) {
            return jsonError(response, 'Invalid object key');
        }

        // Enforce membership.
        const isMember = await redis.sIsMember(`grpMembers:${groupId}`, tokenPayload.subject);
        if (!isMember) return jsonError(response, 'Not a member of this chat', 403);

        const previousObjectKey = (await redis.hGet(`grpInfo:${groupId}`, 'groupPictureKey')) || '';

        const url = R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${objectKey}` : '';

        await redis.hSet(`grpInfo:${groupId}`, {
            groupPictureKey: objectKey,
            groupPictureUrl: url,
        });

        // Best-effort delete of the old object.
        if (
            previousObjectKey &&
            previousObjectKey !== objectKey &&
            previousObjectKey.startsWith(`group-pictures/${groupId}/`) &&
            R2_BUCKET
        ) {
            try {
                await r2Client.send(
                    new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: previousObjectKey }),
                );
            } catch (error) {
                console.warn('Failed to delete previous group picture from Cloudflare R2: ', error);
            }
        }

        // Push updated sidebars to all members.
        const memberIds = await redis.sMembers(`grpMembers:${groupId}`);
        const usernamesPipeline = redis.multi();
        memberIds.forEach((memberId) => usernamesPipeline.hGet(`userInfo:${memberId}`, 'username'));
        const usernames = (await usernamesPipeline.exec()) as unknown as (string | null)[];

        for (let i = 0; i < memberIds.length; i++) {
            const memberId = memberIds[i]!;
            const username = usernames[i] || '';
            await broadcastListOfChats(memberId, username || '');
        }

        return jsonOk(response, { ok: true, url });
    }

    /**
     * POST /start-file-attachment-upload
     *
     * @body
     * { chat: string, fileName: string, contentType: string, sizeInBytes: number }
     *
     * @description
     * Presigns a short-lived PUT URL for uploading an attachment to R2.
     * Validates membership, size (≤ 20 MB), and allowed MIME type.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { uploadUrl: string, objectKey: string, publicUrl: string }
     * - 400/401/403/413 on validation or authorization errors
     * - 503 when R2 is not configured
     */
    if (request.url === '/start-file-attachment-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer '))
            return jsonError(response, 'Authentication required', 401);
        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        if (
            !process.env.R2_ACCOUNT_ID ||
            !process.env.R2_ACCESS_KEY_ID ||
            !process.env.R2_SECRET_ACCESS_KEY ||
            !R2_PUBLIC_BASE_URL ||
            !R2_BUCKET
        ) {
            console.warn('File attachment uploads require Cloudflare R2 to be configured.');
            console.warn(
                'Set the necessary environment variables in server/.env, using server/.env.example as a guide.',
            );
            return jsonError(
                response,
                'File attachment uploads are not configured on the server',
                503,
            );
        }

        const startUploadPayload: unknown = body;
        if (!isStartFileAttachmentUpload(startUploadPayload)) {
            return jsonError(response, 'Invalid payload');
        }
        const { chat, fileName, contentType, sizeInBytes } = startUploadPayload;

        try {
            await assertUserIsMemberOfChat(chat, tokenPayload.subject);
        } catch {
            return jsonError(response, 'Not allowed', 403);
        }

        const fileAttachmentMaxBytes: number = Number(20 * 1024 * 1024);
        if (sizeInBytes > fileAttachmentMaxBytes) return jsonError(response, 'File too large', 413);

        const fileAttachmentAllowedTypes: ReadonlySet<string> = new Set([
            'application/pdf',
            'image/png',
            'image/jpeg',
            'image/webp',
            'text/plain',
            'application/zip',
            'application/x-zip-compressed',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        ]);
        if (!fileAttachmentAllowedTypes.has(contentType))
            return jsonError(response, 'Unsupported file type');

        // Sanitize the provided filename (strip any path components).
        const cleanedFileName = String(fileName).split(/[\\/]/).pop()!;
        const objectKey = `file-attachments/${randomUUID()}/${cleanedFileName}`;

        const put = new PutObjectCommand({
            Bucket: R2_BUCKET,
            Key: objectKey,
            ContentType: contentType,
        });
        const uploadUrl = await getSignedUrl(r2Client, put, { expiresIn: 60 });

        const publicUrl = R2_PUBLIC_BASE_URL ? `${R2_PUBLIC_BASE_URL}/${objectKey}` : '';
        return jsonOk(response, { uploadUrl, objectKey, publicUrl });
    }

    /**
     * POST /commit-file-attachment-upload
     *
     * @body
     * {
     *   chat: string,
     *   objectKey: string,
     *   fileName: string,
     *   sizeInBytes: number,
     *   contentType: string,
     *   publicUrl?: string
     * }
     *
     * @description
     * Commits an attachment upload by creating a `"message"` packet with the
     * attachment metadata, persisting it to Redis, updating sidebars for all
     * participants, and broadcasting to live viewers of the chat.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     *
     * @responses
     * - 200 { ok: true }
     * - 400/401/403 on validation or authorization errors
     */
    if (request.url === '/commit-file-attachment-upload') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer '))
            return jsonError(response, 'Authentication required', 401);
        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const commitUploadPayload: unknown = body;
        if (!isCommitFileAttachmentUpload(commitUploadPayload)) {
            return jsonError(response, 'Invalid payload');
        }
        const { chat, objectKey, fileName, sizeInBytes, contentType, publicUrl } =
            commitUploadPayload;

        try {
            await assertUserIsMemberOfChat(chat, tokenPayload.subject);
        } catch {
            return jsonError(response, 'Not a member of this chat', 403);
        }

        if (!objectKey.startsWith(`file-attachments/`))
            return jsonError(response, 'Invalid object key');

        // Construct an attachment message to persist and broadcast.
        const message: ServerPacket = {
            type: 'message',
            id: randomUUID(),
            chat,
            username: tokenPayload.username,
            timestamp: Date.now(),
            fileAttachment: {
                objectKey,
                fileName: String(fileName).split(/[\\/]/).pop()!,
                sizeInBytes: Number(sizeInBytes) || 0,
                contentType,
                publicUrl: publicUrl || '',
            },
        };

        // Persist newest-first and cap list length like text messages.
        await redis.multi().lPush(chat, JSON.stringify(message)).lTrim(chat, 0, 999).exec();

        // Update recency and broadcast updated sidebars.
        if (chat.startsWith('dm:')) {
            const [, a, b] = chat.split(':');
            const userIdA = await redis.get(`username:${a.toLowerCase()}`);
            const userIdB = await redis.get(`username:${b.toLowerCase()}`);
            if (userIdA && userIdB) {
                const myUserId = tokenPayload.subject;
                const theirUserId = myUserId === userIdA ? userIdB : userIdA;
                const score = message.timestamp!;
                await redis
                    .multi()
                    .zAdd(`userChats:${myUserId}`, { score, value: chat })
                    .zAdd(`userChats:${theirUserId}`, { score, value: chat })
                    .exec();
                const theirUsername = tokenPayload.username === a ? b : a;
                await Promise.all([
                    broadcastListOfChats(myUserId, tokenPayload.username),
                    broadcastListOfChats(theirUserId, theirUsername),
                ]);
            }
        } else if (chat.startsWith('grpCht:')) {
            const groupId = chat.slice(7);
            const memberIds = await redis.sMembers(`grpMembers:${groupId}`);

            const chatsPipeline = redis.multi();
            memberIds.forEach((memberId) => {
                chatsPipeline.zAdd(`userChats:${memberId}`, {
                    score: message.timestamp!,
                    value: chat,
                });
            });
            await chatsPipeline.exec();

            const usernamesPipeline = redis.multi();
            memberIds.forEach((memberId) =>
                usernamesPipeline.hGet(`userInfo:${memberId}`, 'username'),
            );
            const rawUsernames = await usernamesPipeline.exec();
            const names = (rawUsernames as unknown as (string | null)[]) ?? [];

            memberIds.forEach((memberId, i) => {
                const username = names[i] || '';
                broadcastListOfChats(memberId, username);
            });
        }

        // Fan out to live viewers of the chat.
        sendToChatViewers(chat, message);

        return jsonOk(response, { ok: true });
    }

    // ─────────────────────────── Delete a chat ───────────────────────────

    /**
     * POST /delete-chat
     *
     * @body
     * { chat: "dm:<UsernameA>:<UsernameB>" }
     *
     * @description
     * Deletes the DM thread and all its data for both participants:
     * - Deletes message list and read receipts.
     * - Removes the chat from both sidebars.
     * - Broadcasts updated sidebars and instructs active viewers to close.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`; caller must be a participant.
     *
     * @responses
     * - 200 { ok: true }
     * - 400/401/403/404 on validation or authorization errors
     */
    if (request.url === '/delete-chat') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const { chat } = body as { chat?: string };
        if (!chat || !chat.startsWith('dm:')) {
            return jsonError(response, 'Must be a direct message');
        }

        const [, a, b] = chat.split(':');

        // Resolve participant user IDs.
        const [userIdA, userIdB] = await Promise.all([
            redis.get(`username:${a.toLowerCase()}`),
            redis.get(`username:${b.toLowerCase()}`),
        ]);

        if (!userIdA || !userIdB) {
            return jsonError(response, 'One or both usernames do not exist', 404);
        }

        // Only a participant may delete the chat.
        if (tokenPayload.subject !== userIdA && tokenPayload.subject !== userIdB) {
            return jsonError(response, 'Not a member of this chat', 403);
        }

        // Delete messages & receipts; remove from both sidebars.
        await redis
            .multi()
            .del(chat)
            .del(`read:${chat}`)
            .zRem(`userChats:${userIdA}`, chat)
            .zRem(`userChats:${userIdB}`, chat)
            .exec();

        // Refresh sidebars for online devices.
        const [usernameA, usernameB] = await Promise.all([
            redis.hGet(`userInfo:${userIdA}`, 'username'),
            redis.hGet(`userInfo:${userIdB}`, 'username'),
        ]);
        if (userIdA && usernameA) await broadcastListOfChats(userIdA, usernameA);
        if (userIdB && usernameB) await broadcastListOfChats(userIdB, usernameB);
        sendToChatViewers(chat, { type: 'chatDeleted', chat });

        return jsonOk(response, { ok: true });
    }

    // ─────────────────────────── Leave a group ───────────────────────────

    /**
     * POST /leave-group
     *
     * @body
     * { chat: "grpCht:<uuid>" }
     *
     * @description
     * Removes the caller from the group:
     * - Removes membership, last-read watermark, and sidebar entry.
     * - Broadcasts updated member list to current viewers.
     * - If the group becomes empty, deletes its metadata and history.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`; caller must be a current member.
     *
     * @responses
     * - 200 { ok: true }
     * - 400/401/403 on validation or authorization errors
     */
    if (request.url === '/leave-group') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }

        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }

        const { chat } = body as { chat?: string };
        if (!chat || !chat.startsWith('grpCht:')) {
            return jsonError(response, 'Must be a group chat');
        }

        const groupId = chat.slice(7);
        const userId = tokenPayload.subject;

        // Enforce membership.
        const isMember = await redis.sIsMember(`grpMembers:${groupId}`, userId);
        if (!isMember) return jsonError(response, 'Not a member of this chat', 403);

        // Remove membership, watermark, and sidebar entry.
        await redis
            .multi()
            .sRem(`grpMembers:${groupId}`, userId)
            .hDel(`read:${chat}`, userId)
            .zRem(`userChats:${userId}`, chat)
            .exec();

        // Refresh caller's sidebar and instruct their devices to close the chat.
        await broadcastListOfChats(userId, tokenPayload.username);

        for (const socket of allSockets) {
            if (socket.user?.id === userId) {
                socket.send(JSON.stringify({ type: 'chatDeleted', chat } satisfies ServerPacket));
            }
        }

        // Notify current viewers that the member list changed.
        const remainingMemberIds = await redis.sMembers(`grpMembers:${groupId}`);
        if (remainingMemberIds.length > 0) {
            const usernamesPipeline = redis.multi();
            remainingMemberIds.forEach((memberId) =>
                usernamesPipeline.hGet(`userInfo:${memberId}`, 'username'),
            );
            const remainingUsernames = (await usernamesPipeline.exec()) as unknown as (
                | string
                | null
            )[];
            sendToChatViewers(chat, {
                type: 'groupMembers',
                chat,
                groupMembers: remainingUsernames.filter(Boolean) as string[],
            });
        }

        // If the group is now empty, prune metadata and history.
        if (remainingMemberIds.length === 0) {
            await redis
                .multi()
                .del(chat)
                .del(`read:${chat}`)
                .del(`grpMembers:${groupId}`)
                .del(`grpInfo:${groupId}`)
                .exec();
        }

        return jsonOk(response, { ok: true });
    }

    /**
     * POST /set-ai-autocompletion-settings
     *
     * @body
     * { aiAutocompletionEnabled: boolean }
     *
     * @description
     * Persists the caller's preference for AI autocompletion.
     *
     * @auth
     * Requires `Authorization: Bearer <JWT>`.
     */
    if (request.url === '/set-ai-autocompletion-settings') {
        const authorization = String(request.headers['authorization'] || '');
        if (!authorization.startsWith('Bearer ')) {
            return jsonError(response, 'Authentication required', 401);
        }
        let tokenPayload: JwtPayload;
        try {
            tokenPayload = jwt.verify(authorization.slice(7), JWT_SECRET) as JwtPayload;
        } catch {
            return jsonError(response, 'Invalid token', 401);
        }
        const { aiAutocompletionEnabled } = body as { aiAutocompletionEnabled?: unknown };
        if (typeof aiAutocompletionEnabled !== 'boolean') {
            return jsonError(response, 'Invalid value');
        }
        await redis.hSet(`userInfo:${tokenPayload.subject}`, {
            aiAutocompletionEnabled: String(aiAutocompletionEnabled),
        });
        return jsonOk(response, { ok: true });
    }

    /* ────────────────────────────────── Not found ─────────────────────────── */

    // Fallback for unmatched routes.
    return jsonError(response, 'Not found', 404);
});

/* ────────────────────────────────────────────────────────────────────────────
 * Helper utilities
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Send a 200 JSON response with CORS headers.
 *
 * @param response Node HTTP server response.
 * @param body     Serializable payload.
 */
function jsonOk(response: http.ServerResponse, body: unknown): void {
    response.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': CORS_ORIGIN,
    });
    response.end(JSON.stringify(body));
}

/**
 * Send a JSON error response with status and CORS headers.
 *
 * @param response Node HTTP server response.
 * @param message  Human-readable error message.
 * @param status   HTTP status code (default 400).
 */
function jsonError(response: http.ServerResponse, message = 'Bad request', status = 400): void {
    response.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': CORS_ORIGIN,
    });
    response.end(JSON.stringify({ error: message }));
}

/**
 * Map a supported image MIME type to a file extension.
 * Returns an empty string for unsupported types.
 *
 * @param mime Image content type (e.g., "image/png").
 * @returns    File extension (e.g., "png") or an empty string.
 */
function getFileExtensionFromMime(mime: string): string {
    if (mime === 'image/png') return 'png';
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    return '';
}

/**
 * Extract a short text completion from an OpenAI Responses API result.
 * Handles multiple SDK response shapes defensively.
 *
 * @param output OpenAI Responses API result.
 * @returns      Extracted completion text, or an empty string when unavailable.
 */
function getAiAutocompletion(output: unknown): string {
    // Prefer top-level 'output_text' when available.
    if (output && typeof output === 'object' && 'output_text' in output) {
        const value = (output as { output_text?: unknown }).output_text;
        if (typeof value === 'string') return value;
    }

    // Fallback: output[0].content[0].text.value
    if (output && typeof output === 'object' && 'output' in output) {
        const list = (output as { output?: unknown }).output;
        if (Array.isArray(list) && list.length > 0) {
            const first = list[0] as unknown;
            if (first && typeof first === 'object' && 'content' in first) {
                const content = (first as { content?: unknown }).content;
                if (Array.isArray(content) && content.length > 0) {
                    const firstContent = content[0] as unknown;
                    if (
                        firstContent &&
                        typeof firstContent === 'object' &&
                        'text' in firstContent
                    ) {
                        const text = (firstContent as { text?: unknown }).text;
                        if (text && typeof text === 'object' && 'value' in text) {
                            const value = (text as { value?: unknown }).value;
                            if (typeof value === 'string') return value;
                        }
                    }
                }
            }
        }
    }

    return '';
}

/**
 * Assert that a user is a member of the target chat.
 *
 * @param chat   Chat key ("dm:..." or "grpCht:...").
 * @param userId Caller user ID.
 * @throws      When the user is not a member or the key is invalid.
 */
async function assertUserIsMemberOfChat(chat: string, userId: string) {
    if (chat.startsWith('dm:')) {
        const [, a, b] = chat.split(':');
        const userIdA = await redis.get(`username:${a.toLowerCase()}`);
        const userIdB = await redis.get(`username:${b.toLowerCase()}`);
        if (userId !== userIdA && userId !== userIdB) throw new Error('Not a member of this chat');
        return;
    }
    if (chat.startsWith('grpCht:')) {
        const groupId = chat.slice(7);
        const isMember = await redis.sIsMember(`grpMembers:${groupId}`, userId);
        if (!isMember) throw new Error('Not a member of this chat');
        return;
    }
    throw new Error('Invalid chat key');
}

/**
 * Type guard for the start-attachment upload payload.
 */
function isStartFileAttachmentUpload(input: unknown): input is StartFileAttachmentUpload {
    const potential = input as Partial<StartFileAttachmentUpload>;
    return (
        !!potential &&
        typeof potential.chat === 'string' &&
        typeof potential.fileName === 'string' &&
        typeof potential.contentType === 'string' &&
        typeof potential.sizeInBytes === 'number'
    );
}

/**
 * Type guard for the commit-attachment upload payload.
 */
function isCommitFileAttachmentUpload(input: unknown): input is CommitFileAttachmentUpload {
    const potential = input as Partial<CommitFileAttachmentUpload>;
    return (
        !!potential &&
        typeof potential.chat === 'string' &&
        typeof potential.fileName === 'string' &&
        typeof potential.contentType === 'string' &&
        typeof potential.sizeInBytes === 'number' &&
        typeof potential.objectKey === 'string'
    );
}
