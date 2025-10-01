// shared/types.ts

/**
 * Nexus Messenger — Wire protocol types (shared).
 *
 * @overview
 * Defines the JSON payload shapes exchanged between the server and the browser
 * over WebSocket and the auxiliary metadata rendered by the client UI. These
 * types are *authoritative* for request/response validation and UI rendering.
 *
 * @conventions
 * - Unknown fields may appear in any packet and **must** be ignored by receivers.
 * - All timestamps are expressed in **milliseconds** since the Unix epoch.
 * - Field names are stable and case-sensitive.
 *
 * @chat-keys
 * - Direct Message (DM):    "dm:<UsernameA>:<UsernameB>"  — display names in canonical casing;
 *                           pair sorted alphabetically (case-insensitive).
 * - Group chat:             "grpCht:<uuid>"               — UUID identifies the group.
 */

/* ────────────────────────────────────────────────────────────────────────────
 * Server → Client packets
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Packet emitted by the server over WebSocket.
 *
 * @discriminator
 * - `type` determines which optional fields are present.
 *
 * @variants
 * - `"welcome"`       Connection acknowledgement.
 * - `"onlineUsers"`   Snapshot of currently online usernames.
 * - `"chats"`         Sidebar data for the authenticated user.
 * - `"chatMessages"`  Historical messages for a chat (chronological; oldest → newest).
 * - `"message"`       Single message event (text or file-attachment).
 * - `"typing"`        Typing state update for a chat.
 * - `"readReceipt"`   Watermark indicating messages up to a timestamp are read.
 * - `"chatDeleted"`   Instruction to close a chat locally (e.g., DM deleted or group left/emptied).
 * - `"groupMembers"`  Member list for a group chat.
 */
export interface ServerPacket {
    type:
        | 'welcome'
        | 'onlineUsers'
        | 'chats'
        | 'chatMessages'
        | 'message'
        | 'typing'
        | 'readReceipt'
        | 'chatDeleted'
        | 'groupMembers';

    /**
     * Stable UUID associated with the packet.
     *
     * @presence
     * - `"message"` : Unique message identifier.
     * - `"welcome"` : Unique connection identifier.
     */
    id?: string;

    /**
     * Snapshot of online users.
     *
     * @presence
     * - `"onlineUsers"`.
     */
    users?: string[];

    /**
     * Sidebar entries for the recipient.
     *
     * @presence
     * - `"chats"`.
     */
    chats?: ChatInfo[];

    /**
     * Historical messages for a chat.
     *
     * @format
     * - Each array element is a **JSON string** representing a `"message"` packet.
     * - Ordered **oldest-first** for direct rendering.
     *
     * @presence
     * - `"chatMessages"`.
     */
    messages?: string[];

    /**
     * Target chat key.
     *
     * @examples
     * - `"dm:Alice:Bob"`
     * - `"grpCht:550e8400-e29b-41d4-a716-446655440000"`
     *
     * @presence
     * - `"message"`, `"typing"`, `"chatMessages"`, `"readReceipt"`, `"chatDeleted"`,
     *   `"groupMembers"`.
     */
    chat?: string;

    /**
     * Display name of the actor associated with this packet.
     *
     * @presence
     * - `"message"`, `"typing"`.
     */
    username?: string;

    /**
     * UTF-8 message content for text messages.
     *
     * @presence
     * - `"message"` when the event represents a text message.
     */
    messageContent?: string;

    /**
     * File attachment metadata for attachment messages.
     *
     * @presence
     * - `"message"` when the event represents a file attachment.
     */
    fileAttachment?: FileAttachment;

    /**
     * Timestamp in epoch milliseconds.
     *
     * @usage
     * - Message timestamp (`"message"`, `"chatMessages"`).
     * - Sort key for sidebar entries (`"chats"`).
     * - Read watermark (`"readReceipt"`).
     */
    timestamp?: number;

    /**
     * Typing indicator state within a chat.
     * - `true`  → user is typing.
     * - `false` → user stopped typing.
     *
     * @presence
     * - `"typing"`.
     */
    isTyping?: boolean;

    /**
     * Member list for a group chat.
     *
     * @presence
     * - `"groupMembers"`.
     */
    groupMembers?: string[];
}

/* ────────────────────────────────────────────────────────────────────────────
 * Client → Server packets
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Packet sent by the client over WebSocket.
 *
 * @scope
 * Every action is scoped to a single chat; `chat` is always required.
 *
 * @variants
 * - `"viewChat"`     Select a chat and request historical messages.
 * - `"message"`      Send a message (text only; file messages are sent via HTTP, then broadcast).
 * - `"typing"`       Update typing state in a chat.
 * - `"readMessage"`  Report the highest message timestamp observed by the client.
 */
export interface ClientPacket {
    type: 'message' | 'typing' | 'viewChat' | 'readMessage';

    /**
     * Target chat key.
     * - DM    : `"dm:<UsernameA>:<UsernameB>"`
     * - Group : `"grpCht:<uuid>"`
     */
    chat: string;

    /**
     * Message content for `"message"` packets.
     *
     * @presence
     * - Required when `type === "message"`.
     */
    messageContent?: string;

    /**
     * Typing state toggle for `"typing"` packets.
     *
     * @presence
     * - Required when `type === "typing"`.
     */
    isTyping?: boolean;

    /**
     * Highest message timestamp observed by the client.
     *
     * @presence
     * - Required when `type === "readMessage"`.
     */
    timestamp?: number;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Sidebar metadata
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Sidebar entry describing a chat as rendered in the chat list.
 */
export interface ChatInfo {
    /**
     * Chat key.
     * - DM    : `"dm:<UsernameA>:<UsernameB>"`
     * - Group : `"grpCht:<uuid>"`
     */
    chat: string;

    /**
     * Display name for the sidebar.
     * - DM    : The other participant's username.
     * - Group : The group name.
     */
    name: string;

    /**
     * Indicates a group chat when `true`. Omitted for DMs.
     */
    isGroup?: boolean;

    /**
     * Latest activity timestamp used for sorting (descending).
     * Typically equals the timestamp of the most recent message or the group creation time.
     */
    latestActivity: number;

    /**
     * Preview of the most recent message, if present.
     */
    latestMessage?: {
        /** Author's display name. */
        username: string;
        /** Truncated or preprocessed human-readable preview text. */
        messageContent: string;
        /** Message timestamp in epoch milliseconds. */
        timestamp: number;
    };

    /**
     * Unread count for the authenticated user.
     * Omitted when zero.
     */
    unreadMessagesCount?: number;

    /**
     * Optional profile image URL.
     * - DM    : The other participant’s profile picture.
     * - Group : Group picture when available.
     */
    profilePictureUrl?: string;
}

/**
 * Metadata describing a file attachment embedded as a message.
 */
export interface FileAttachment {
    /** Original file name for display. */
    fileName: string;

    /** MIME type (e.g., `"application/pdf"`). */
    contentType: string;

    /** File size in bytes. */
    sizeInBytes: number;

    /** Cloudflare R2 object key. */
    objectKey: string;

    /** Optional public URL for direct download or preview. */
    publicUrl?: string;
}
