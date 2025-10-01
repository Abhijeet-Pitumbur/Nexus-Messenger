// client/src/App.tsx

/**
 * Nexus Messenger — Main application surface.
 *
 * @overview
 * Renders the authenticated chat experience and coordinates:
 * - Sidebar chat listing (DMs and groups) with unread counts and previews.
 * - Active chat pane with message history, typing indicators, and read receipts.
 * - Real-time synchronization via WebSocket and supplementary REST lookups.
 * - Profile picture handling and group picture updates through presigned uploads.
 * - AI inline autocompletion settings and requests.
 *
 * @state-ownership
 * - Sidebar: chat list and current selection.
 * - Active chat: message list, typing state, read receipts.
 * - Header subline: DM presence/last-seen or group member list.
 * - Authenticated user's profile picture URL.
 */

import { useEffect, useRef, useState, useCallback, useMemo, useLayoutEffect } from 'react';
import { API_BASE_URL } from './config';
import { useWebSocket } from './hooks/useWebSocket';
import { useLoadingOverlay } from './hooks/LoadingOverlayProvider';
import { useBanner } from './hooks/BannerProvider';
import type { ServerPacket, ChatInfo, ClientPacket } from '../../shared/types';
import { ChatsSidebarPane } from './components/ChatsSidebarPane';
import { CurrentChatPane } from './components/CurrentChatPane';
import { getDefaultProfilePicture } from './lib/defaultProfilePictures';

/**
 * Canonical client-side shape for a chat message after JSON parsing.
 * Mirrors the `"message"` variant of `ServerPacket`.
 */
interface Message {
    type: 'message';
    id: string;
    chat: string;
    username: string;
    messageContent?: string;
    timestamp: number;
    fileAttachment?: {
        fileName: string;
        contentType: string;
        sizeInBytes: number;
        objectKey: string;
        publicUrl?: string;
    };
}

/** Props for the main application component. */
interface AppProps {
    /** Display name extracted from the JWT payload. */
    myUsername: string;

    /** Optional callback invoked on sign-out to clear authentication state. */
    handleSignOut?: () => void;
}

/**
 * Main application component.
 *
 * @param myUsername Display name of the authenticated user.
 * @param handleSignOut Optional sign-out callback.
 * @returns The full chat UI.
 *
 * @responsibilities
 * - Establishes a WebSocket connection and processes server packets.
 * - Fetches and displays chat metadata and profile/group details via REST.
 * - Manages message list, typing indicators, read receipts, and uploads.
 * - Maintains AI autocompletion preferences and triggers requests on demand.
 */
export default function App({ myUsername, handleSignOut }: AppProps) {
    /* ───────────────────────────── WebSocket connection ───────────────────── */

    const { socket, connected } = useWebSocket();

    /* ─────────────────────────────── Sidebar state ─────────────────────────── */

    /** Collection of chats for the sidebar, sorted by latest activity. */
    const [sidebarChats, setSidebarChats] = useState<ChatInfo[]>([]);

    /* ────────────────────────────── Active chat state ──────────────────────── */

    /** Chat key currently selected by the user. */
    const [currentChat, setCurrentChat] = useState<string | null>(null);

    /**
     * Chat key that is fully visible (after history loads).
     * Used to prevent sending read receipts during active chat switches.
     */
    const [visibleChat, setVisibleChat] = useState<string | null>(null);

    /** Indicates that a chat switch is in progress (history being fetched). */
    const [isSwitchingChat, setIsSwitchingChat] = useState(false);

    /** Message list for the visible chat (chronological). */
    const [currentMessages, setCurrentMessages] = useState<Message[]>([]);

    /** Set of usernames currently typing in the visible chat. */
    const [typers, setTypers] = useState<Set<string>>(new Set());

    /** Snapshot of online usernames (used for DM header updates). */
    const [, setOnline] = useState<string[]>([]);

    /** Last read watermarks recorded locally for the authenticated user, per chat. */
    const [lastReadByMe, setLastReadByMe] = useState<Record<string, number>>({});

    /** Last read watermarks for the other participant(s), per chat. */
    const [lastReadByThem, setLastReadByThem] = useState<Record<string, number>>({});

    /** Subline metadata for a DM: presence and last-seen. */
    const [otherParticipantStatus, setOtherParticipantStatus] = useState<{
        username: string;
        isOnline: boolean;
        lastSeen?: number;
    } | null>(null);

    /** Member list for group chats (header subline). */
    const [groupMembers, setGroupMembers] = useState<string[]>([]);

    /** Scroll container for the message list; used for auto-scroll to bottom. */
    const messagesListRef = useRef<HTMLDivElement>(null);

    /** Preference flag for the AI autocompletion feature. */
    const [aiAutocompletionEnabled, setAiAutocompletionEnabled] = useState(true);

    /** URL of the authenticated user's current profile picture. */
    const [profilePicture, setProfilePicture] = useState<string | null>(null);

    /** Hidden file input used for selecting a new profile picture. */
    const profilePictureInputRef = useRef<HTMLInputElement>(null);

    /** Hidden file input used for selecting a new group picture. */
    const groupPictureInputRef = useRef<HTMLInputElement>(null);

    const loadingOverlay = useLoadingOverlay();
    const { showBanner } = useBanner();

    /* ────────────────────────────── REST: /get-chats ──────────────────────── */

    /**
     * Fetch chat metadata for the authenticated user.
     *
     * @effects
     * Populates `sidebarChats` with server-computed metadata including unread counts.
     */
    const getChats = useCallback(async () => {
        const token = localStorage.getItem('token');
        if (!token) return;

        const response = await fetch(`${API_BASE_URL}/get-chats`, {
            headers: { Authorization: `Bearer ${token}` },
        });

        if (response.ok) {
            const { chats } = (await response.json()) as { chats: ChatInfo[] };
            setSidebarChats(chats);
        }
    }, []);

    // Initial sidebar population on mount.
    useEffect(() => {
        getChats();
    }, [getChats]);

    /* ───────────────────────── WebSocket packet handling ──────────────────── */

    /**
     * Attach a message event listener and handle all server packet variants.
     *
     * @behavior
     * - `"chatMessages"`: replace the message list when the requested chat's history arrives.
     * - `"chats"`: refresh sidebar entries.
     * - `"message"`: append to the open chat and acknowledge if authored by others.
     * - `"onlineUsers"`: update presence; refresh DM header as needed.
     * - `"readReceipt"`: update the watermark for other participant(s).
     * - `"typing"`: update live typing indicators for the visible chat.
     * - `"chatDeleted"`: close the chat if the user is currently viewing it.
     * - `"groupMembers"`: update header subline for group chats.
     */
    useEffect(() => {
        const currentSocket = socket.current;
        if (!currentSocket) return;

        function onMessage(event: MessageEvent) {
            const packet = JSON.parse(event.data) as ServerPacket;

            switch (packet.type) {
                case 'chatMessages': {
                    // Replace the message list when a new list arrives for the current chat.
                    if (packet.chat === currentChat && packet.messages) {
                        const messages = packet.messages.map(
                            (message) => JSON.parse(message) as Message,
                        );
                        setCurrentMessages(messages);
                        setVisibleChat(packet.chat);
                        setIsSwitchingChat(false);
                    }
                    break;
                }

                case 'chats': {
                    setSidebarChats(packet.chats!);
                    break;
                }

                case 'message': {
                    // Ensure sidebar reflects new activity and DM creation if needed.
                    getChats();

                    // Append to the open chat and auto-acknowledge messages from others.
                    if (packet.chat === visibleChat) {
                        setCurrentMessages((messages) => [...messages, packet as Message]);

                        if (packet.username !== myUsername) {
                            currentSocket!.send(
                                JSON.stringify({
                                    type: 'readMessage',
                                    chat: packet.chat,
                                    timestamp: packet.timestamp,
                                } satisfies ClientPacket),
                            );
                            setLastReadByMe((previous) => ({
                                ...previous,
                                [packet.chat!]: packet.timestamp!,
                            }));
                        }
                    }
                    break;
                }

                case 'onlineUsers': {
                    const onlineUsers = packet.users || [];
                    setOnline(onlineUsers);

                    // Update DM header proactively when presence changes.
                    if (visibleChat && !isGroup(visibleChat)) {
                        const otherParticipant = getOtherDmParticipant(visibleChat, myUsername);
                        const otherParticipantOnline = onlineUsers.includes(otherParticipant);
                        setOtherParticipantStatus((previous) => {
                            if (!previous) return previous;
                            if (otherParticipantOnline && !previous.isOnline) {
                                // User came online → display "online" and clear last-seen.
                                return { ...previous, isOnline: true, lastSeen: undefined };
                            }
                            if (!otherParticipantOnline && previous.isOnline) {
                                // User went offline → fetch last-seen once.
                                (async () => {
                                    const response = await fetch(
                                        `${API_BASE_URL}/get-user-status?username=${encodeURIComponent(otherParticipant)}`,
                                    );
                                    if (response.ok) {
                                        const data = (await response.json()) as {
                                            isOnline: boolean;
                                            lastSeen?: number;
                                        };
                                        setOtherParticipantStatus((prev) =>
                                            prev
                                                ? {
                                                      ...prev,
                                                      isOnline: data.isOnline,
                                                      lastSeen: data.lastSeen,
                                                  }
                                                : prev,
                                        );
                                    }
                                })();
                            }
                            return previous;
                        });
                    }
                    break;
                }

                case 'readReceipt': {
                    const { chat, timestamp } = packet;
                    if (!chat || typeof timestamp !== 'number') break;
                    setLastReadByThem((previous) => {
                        const previousTimestamp = previous[chat] ?? 0;
                        if (timestamp <= previousTimestamp) return previous;
                        return { ...previous, [chat]: timestamp };
                    });
                    break;
                }

                case 'typing': {
                    if (packet.chat === visibleChat && typeof packet.isTyping === 'boolean') {
                        setTypers((oldList) => {
                            const newList = new Set(oldList);
                            if (packet.isTyping) newList.add(packet.username!);
                            else newList.delete(packet.username!);
                            return newList;
                        });
                    }
                    break;
                }

                case 'chatDeleted': {
                    if (packet.chat === visibleChat) {
                        setCurrentMessages([]);
                        setVisibleChat(null);
                        setCurrentChat(null);
                        setTypers(new Set());
                        setOtherParticipantStatus(null);
                        setGroupMembers([]);
                        showBanner({ type: 'error', message: 'Chat deleted' });
                    }
                    break;
                }

                case 'groupMembers': {
                    if (packet.chat === visibleChat && Array.isArray(packet.groupMembers)) {
                        setGroupMembers(packet.groupMembers);
                    }
                    break;
                }
            }
        }

        currentSocket.addEventListener('message', onMessage);
        return () => currentSocket.removeEventListener('message', onMessage);
    }, [socket, currentChat, visibleChat, getChats, myUsername, showBanner]);

    /* ─────────────────────────── View chat on selection ───────────────────── */

    /**
     * Request historical messages when the current chat changes.
     *
     * @behavior
     * Sends `"viewChat"` to the server, which responds with `"chatMessages"`.
     * DM chats also receive a replay of the other participant's read watermark.
     */
    useEffect(() => {
        const currentSocket = socket.current;
        if (!currentSocket || !currentChat) return;

        setIsSwitchingChat(true);
        currentSocket.send(
            JSON.stringify({ type: 'viewChat', chat: currentChat } satisfies ClientPacket),
        );
    }, [socket, currentChat]);

    /**
     * Reset visible state when no chat is selected.
     */
    useEffect(() => {
        if (currentChat === null) {
            setVisibleChat(null);
            setCurrentMessages([]);
            setTypers(new Set());
            setOtherParticipantStatus(null);
            setGroupMembers([]);
        }
    }, [currentChat]);

    /* ─────────────────────────────── UI event handlers ────────────────────── */

    /**
     * Create or open a new direct message chat.
     *
     * @param newDmUsername Target username.
     * @returns `true` when the action succeeded; `false` otherwise.
     *
     * @flow
     * - Validates input (non-empty, not self).
     * - Verifies the username via `GET /get-user-status`.
     * - Constructs the chat key deterministically (alphabetical pair).
     * - Updates local sidebar state optimistically.
     */
    const handleCreateNewDm = useCallback(
        async (newDmUsername: string): Promise<boolean> => {
            const otherParticipant = newDmUsername.trim();
            if (!otherParticipant || otherParticipant.toLowerCase() === myUsername.toLowerCase()) {
                return false;
            }

            const token = localStorage.getItem('token');
            if (!token) return false;

            // Validate existence of username.
            const response = await fetch(
                `${API_BASE_URL}/get-user-status?username=${encodeURIComponent(otherParticipant)}`,
            );
            if (!response.ok) {
                showBanner({ type: 'error', message: 'This username does not exist' });
                return false;
            }

            const { username: otherParticipantUsername } = (await response.json()) as {
                username: string;
            };

            // Build the chat key and update UI.
            const [a, b] = [myUsername, otherParticipantUsername].sort((x, y) =>
                x.localeCompare(y, undefined, { sensitivity: 'base' }),
            );
            const chat = `dm:${a}:${b}`;
            setCurrentChat(chat);

            setSidebarChats((previous) =>
                previous.some((chatItem) => chatItem.chat === chat)
                    ? previous
                    : [
                          ...previous,
                          { chat, name: otherParticipantUsername, latestActivity: Date.now() },
                      ],
            );

            return true;
        },
        [myUsername, showBanner],
    );

    /**
     * Create a new group chat and open it.
     *
     * @param payload.groupName Group name.
     * @param payload.members   List of other participant usernames.
     * @returns `true` when the action succeeded; `false` otherwise.
     *
     * @flow
     * - Validates input (group name present, at least two other members).
     * - Calls `POST /create-group`.
     * - On success, inserts the chat into the sidebar if missing and selects it.
     */
    const handleCreateNewGroup = useCallback(
        async ({ groupName, members }: { groupName: string; members: string[] }) => {
            if (!groupName || members.length < 2) return false;

            const token = localStorage.getItem('token');
            if (!token) return false;

            const response = await fetch(`${API_BASE_URL}/create-group`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ name: groupName, members }),
            });

            const data = await response.json();
            if (!response.ok) {
                showBanner({ type: 'error', message: data.error || 'Failed to create group' });
                return false;
            }

            const { chat } = data as { chat: string };

            setSidebarChats((previous) =>
                previous.some((chatItem) => chatItem.chat === chat)
                    ? previous
                    : [
                          ...previous,
                          { chat, name: groupName, latestActivity: Date.now(), isGroup: true },
                      ],
            );
            setCurrentChat(chat);
            return true;
        },
        [showBanner],
    );

    /* ─────────────────────────── Header subline metadata ──────────────────── */

    /**
     * Refresh header subline when the visible chat changes.
     *
     * @behavior
     * - DM: fetch presence and last-seen of the other participant.
     * - Group: fetch member list.
     */
    useEffect(() => {
        setOtherParticipantStatus(null);
        setGroupMembers([]);

        if (!visibleChat) return;

        const token = localStorage.getItem('token') || '';

        if (!isGroup(visibleChat)) {
            const otherParticipant = getOtherDmParticipant(visibleChat, myUsername);
            (async () => {
                const response = await fetch(
                    `${API_BASE_URL}/get-user-status?username=${encodeURIComponent(otherParticipant)}`,
                    {
                        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                    },
                );
                if (response.ok) {
                    const data = (await response.json()) as {
                        username: string;
                        isOnline: boolean;
                        lastSeen?: number;
                    };
                    setOtherParticipantStatus(data);
                }
            })();
        } else {
            (async () => {
                const response = await fetch(
                    `${API_BASE_URL}/get-group-members?chat=${encodeURIComponent(visibleChat)}`,
                    {
                        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                    },
                );
                if (response.ok) {
                    const data = (await response.json()) as { members: string[] };
                    setGroupMembers(data.members);
                }
            })();
        }
    }, [visibleChat, myUsername]);

    /**
     * Derive the set of names to display in the typing subline.
     *
     * @rules
     * - Group chats: show all other users currently typing.
     * - DMs: only show the other participant if typing.
     */
    const displayTypers = useMemo(() => {
        const names = Array.from(typers).filter((n) => n !== myUsername);

        if (!currentChat) return [];

        if (isGroup(currentChat)) {
            return names;
        } else {
            const otherParticipant = getOtherDmParticipant(currentChat, myUsername);
            return names.includes(otherParticipant) ? [otherParticipant] : [];
        }
    }, [typers, myUsername, currentChat]);

    /** Human-readable typing subline text. */
    const typingSubline =
        currentChat && displayTypers.length > 0
            ? isGroup(currentChat)
                ? `${displayTypers.join(', ')} typing…`
                : 'typing…' // DM
            : '';

    /* ────────────────────────────── AI context memo ───────────────────────── */

    /**
     * Build a compact list of recent messages for AI autocompletion context.
     * Limits to the last 25 messages to bound payload size.
     */
    const messagesForAiAutocompletion = useMemo(
        () =>
            visibleChat
                ? currentMessages.slice(-25).map((message) => ({
                      username: message.username,
                      messageContent:
                          message.messageContent ??
                          (message.fileAttachment
                              ? `${message.fileAttachment.fileName} [File attachment of ${message.fileAttachment.sizeInBytes} bytes]`
                              : ''),
                      timestamp: message.timestamp,
                  }))
                : [],
        [visibleChat, currentMessages],
    );

    /**
     * Fetch the current user's profile picture URL on mount.
     * Uses a public GET endpoint keyed by username.
     */
    useEffect(() => {
        (async () => {
            const response = await fetch(
                `${API_BASE_URL}/get-profile-picture?username=${encodeURIComponent(myUsername)}`,
            );
            if (response.ok) {
                const data = (await response.json()) as { url?: string };
                setProfilePicture(data.url || null);
            }
        })();
    }, [myUsername]);

    /**
     * Trigger the hidden file input to change the user's profile picture.
     */
    function clickChangeProfilePicture() {
        profilePictureInputRef.current?.click();
    }

    /**
     * Handle selection and upload of a new profile picture.
     *
     * @flow
     * 1) Validate file type and size.
     * 2) Request a presigned PUT URL from the server.
     * 3) Upload directly to Cloudflare R2.
     * 4) Commit the object key so the server persists the public URL.
     * 5) Update local state with a cache-busted URL for immediate refresh.
     */
    async function onPickProfilePicture(event: React.ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = ''; // reset input for subsequent selections
        if (!file) return;

        // Basic validation.
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
            showBanner({ type: 'error', message: 'Choose a PNG, JPEG, or WEBP image' });
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            showBanner({ type: 'error', message: 'Choose an image of less than 2 MB' });
            return;
        }

        const token = localStorage.getItem('token') || '';
        if (!token) return;

        await loadingOverlay.withOverlay(async () => {
            // Request a presigned PUT URL.
            const startUpload = await fetch(`${API_BASE_URL}/start-profile-picture-upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ contentType: file.type }),
            });

            if (!startUpload.ok) {
                const error = await startUpload.json().catch(() => ({}));
                showBanner({
                    type: 'error',
                    message: error.error || 'Failed to upload image',
                });
                return;
            }

            const { uploadUrl, objectKey, publicUrl } = (await startUpload.json()) as {
                uploadUrl: string;
                objectKey: string;
                publicUrl: string;
            };

            // PUT the file directly to R2.
            const putToR2 = await fetch(uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': file.type },
                body: file,
            });
            if (!putToR2.ok) {
                showBanner({ type: 'error', message: 'Failed to upload image' });
                return;
            }

            // Commit the object key.
            const commitUpload = await fetch(`${API_BASE_URL}/commit-profile-picture-upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ objectKey }),
            });

            if (!commitUpload.ok) {
                showBanner({ type: 'error', message: 'Failed to upload image' });
                return;
            }

            // Cache-bust for immediate refresh.
            const versionedUrl = publicUrl ? `${publicUrl}?v=${Date.now()}` : null;
            if (versionedUrl) setProfilePicture(versionedUrl);
        });
        showBanner({ type: 'info', message: 'Successfully changed profile picture' });
    }

    /**
     * Trigger the hidden file input to change the group picture.
     */
    function clickChangeGroupPicture() {
        groupPictureInputRef.current?.click();
    }

    /**
     * Handle selection and upload of a new group picture.
     *
     * @flow
     * - Validates file type/size.
     * - Obtains a presigned URL for the group.
     * - Uploads to R2 and commits the picture.
     * - Server broadcasts updated sidebars to group members.
     */
    async function onPickGroupPicture(event: React.ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || !currentChat || !isGroup(currentChat)) return;

        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
            showBanner({ type: 'error', message: 'Choose a PNG, JPEG, or WEBP image' });
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            showBanner({ type: 'error', message: 'Choose an image of less than 2 MB' });
            return;
        }

        const token = localStorage.getItem('token') || '';
        if (!token) return;

        await loadingOverlay.withOverlay(async () => {
            // Presign.
            const startUpload = await fetch(`${API_BASE_URL}/start-group-picture-upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ chat: currentChat, contentType: file.type }),
            });

            if (!startUpload.ok) {
                const error = await startUpload.json().catch(() => ({}));
                showBanner({
                    type: 'error',
                    message: error.error || 'Failed to upload image',
                });
                return;
            }

            const { uploadUrl, objectKey } = (await startUpload.json()) as {
                uploadUrl: string;
                objectKey: string;
                publicUrl: string;
            };

            // PUT to R2.
            const putToR2 = await fetch(uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': file.type },
                body: file,
            });
            if (!putToR2.ok) {
                showBanner({ type: 'error', message: 'Failed to upload image' });
                return;
            }

            // Commit on server.
            const commitUpload = await fetch(`${API_BASE_URL}/commit-group-picture-upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ chat: currentChat, objectKey }),
            });
            if (!commitUpload.ok) {
                showBanner({ type: 'error', message: 'Failed to upload image' });
                return;
            }
        });
        showBanner({ type: 'info', message: 'Successfully changed group picture' });
    }

    /* ────────────────────────────── Auto-read watermark ───────────────────── */

    /**
     * Automatically send a `"readMessage"` watermark when the newest message
     * in the visible chat changes and the local watermark is behind.
     */
    useEffect(() => {
        if (!visibleChat || currentMessages.length === 0) return;

        const currentSocket = socket.current;
        if (!currentSocket || currentSocket.readyState !== WebSocket.OPEN) return;

        const lastRead = currentMessages[currentMessages.length - 1]!.timestamp;
        if (lastRead === lastReadByMe[visibleChat]) return;

        currentSocket.send(
            JSON.stringify({
                type: 'readMessage',
                chat: visibleChat,
                timestamp: lastRead,
            } satisfies ClientPacket),
        );
        setLastReadByMe((previous) => ({ ...previous, [visibleChat]: lastRead }));
    }, [currentMessages, visibleChat, socket, lastReadByMe]);

    /* ─────────────────────────── AI settings bootstrap ────────────────────── */

    /**
     * Load persisted AI autocompletion preference.
     * Defaults to `true` when the server has no stored value.
     */
    useEffect(() => {
        (async () => {
            const token = localStorage.getItem('token');
            if (!token) return;
            const response = await fetch(`${API_BASE_URL}/get-ai-autocompletion-settings`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!response.ok) return;
            const data = await response.json().catch(() => ({}));
            if (Object.prototype.hasOwnProperty.call(data, 'aiAutocompletionEnabled')) {
                setAiAutocompletionEnabled(!!data.aiAutocompletionEnabled);
            }
        })();
    }, []);

    /**
     * Toggle AI autocompletion preference and persist on the server.
     *
     * @behavior
     * - Optimistically updates local state.
     * - Rolls back if the server call fails.
     */
    const toggleAiAutocompletion = useCallback(async () => {
        const nextValue = !aiAutocompletionEnabled;
        setAiAutocompletionEnabled(nextValue); // optimistic
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const response = await fetch(`${API_BASE_URL}/set-ai-autocompletion-settings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ aiAutocompletionEnabled: nextValue }),
            });
            if (!response.ok) throw new Error('Failed to save AI autocompletion settings');
            showBanner({
                type: 'info',
                message:
                    'Successfully ' +
                    (nextValue ? 'enabled' : 'disabled') +
                    ' AI message autocomplete',
            });
        } catch {
            // Roll back on failure.
            setAiAutocompletionEnabled(!nextValue);
            showBanner({ type: 'error', message: 'Failed to save settings' });
        }
    }, [aiAutocompletionEnabled, showBanner]);

    /* ─────────────────────────── Auto-scroll on updates ───────────────────── */

    /**
     * Scroll the message list to the bottom whenever the list or visible chat changes.
     */
    useLayoutEffect(() => {
        const messagesList = messagesListRef.current;
        if (!messagesList) return;
        messagesList.scrollTop = messagesList.scrollHeight;
    }, [visibleChat, currentMessages]);

    /* ───────────────────────────────────── UI ─────────────────────────────── */

    return (
        <div className="chat-page-container">
            <ChatsSidebarPane
                myUsername={myUsername}
                connected={connected}
                sidebarChats={sidebarChats}
                setSidebarChats={setSidebarChats}
                currentChat={visibleChat}
                setCurrentChat={setCurrentChat}
                profilePicture={profilePicture}
                profilePictureInputRef={profilePictureInputRef}
                onPickProfilePicture={onPickProfilePicture}
                clickChangeProfilePicture={clickChangeProfilePicture}
                onCreateNewDm={handleCreateNewDm}
                onCreateNewGroup={handleCreateNewGroup}
                onSignOut={handleSignOut}
                formatTimestamp={formatTimestamp}
                getDefaultProfilePicture={getDefaultProfilePicture}
                aiAutocompletionEnabled={aiAutocompletionEnabled}
                onToggleAiAutocompletion={toggleAiAutocompletion}
            />

            <CurrentChatPane
                myUsername={myUsername}
                currentChat={visibleChat}
                sidebarChats={sidebarChats}
                currentMessages={currentMessages}
                messagesListRef={messagesListRef}
                lastReadByThem={lastReadByThem}
                typingSubline={typingSubline}
                otherParticipantStatus={otherParticipantStatus}
                groupMembers={groupMembers}
                socket={isSwitchingChat ? null : socket.current}
                messagesForAiAutocompletion={messagesForAiAutocompletion}
                groupPictureInputRef={groupPictureInputRef}
                onPickGroupPicture={onPickGroupPicture}
                clickChangeGroupPicture={clickChangeGroupPicture}
                getDefaultProfilePicture={getDefaultProfilePicture}
                formatTimestamp={formatTimestamp}
                isGroup={isGroup}
                getOtherDmParticipant={getOtherDmParticipant}
                setCurrentChat={setCurrentChat}
                setSidebarChats={setSidebarChats}
                aiAutocompletionEnabled={aiAutocompletionEnabled}
            />
        </div>
    );
}

/**
 * Format a timestamp for display.
 *
 * @param timestamp Epoch in milliseconds or seconds.
 * @param options   Optional formatting options `{ timeZone?: string; now?: number }`.
 * @returns Human-readable string:
 *  - `"HH:mm"` for the same calendar day.
 *  - `"d MMM, HH:mm"` for the same calendar year but a different day.
 *  - `"d MMM yyyy, HH:mm"` otherwise.
 *
 * @notes
 * Seconds are normalized to milliseconds when `< 1e12`.
 */
function formatTimestamp(timestamp: number, options?: { timeZone?: string; now?: number }) {
    // Promote seconds to milliseconds if needed.
    if (timestamp < 1e12) timestamp = timestamp * 1000;

    const timeZone = options?.timeZone;
    const now = options?.now ?? Date.now();

    const date = new Date(timestamp);
    const nowAsDate = new Date(now);

    const timeFormat = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });

    // Same calendar day.
    const isSameDay =
        date.toLocaleDateString('en-GB', { timeZone }) ===
        nowAsDate.toLocaleDateString('en-GB', { timeZone });
    if (isSameDay) {
        return timeFormat.format(date);
    }

    // Same calendar year.
    const isSameYear = date.getFullYear() === nowAsDate.getFullYear();
    if (isSameYear) {
        return new Intl.DateTimeFormat('en-GB', {
            timeZone,
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(date);
    }

    // Different year.
    return new Intl.DateTimeFormat('en-GB', {
        timeZone,
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(date);
}

/**
 * Type guard for group chat keys.
 *
 * @param chat Chat key string or null.
 * @returns `true` when the key is a group chat (`"grpCht:*"`).
 */
function isGroup(chat: string | null): chat is string {
    return !!chat && chat.startsWith('grpCht:');
}

/**
 * Resolve the other participant's display name for a DM chat key.
 *
 * @param chat       Chat key in the form `"dm:<UsernameA>:<UsernameB>"`.
 * @param myUsername Display name of the authenticated user.
 * @returns The other participant's display name.
 */
function getOtherDmParticipant(chat: string, myUsername: string) {
    const [, a, b] = chat.split(':');
    return a === myUsername ? b : a;
}
