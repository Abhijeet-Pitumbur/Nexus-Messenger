// client/src/components/MessageInput.tsx

/**
 * Nexus Messenger — Message input with inline AI autocompletion.
 *
 * @overview
 * Renders a single-line composer with:
 * - Typing indicators over WebSocket (with inactivity timeout).
 * - Debounced, cancellable HTTP calls for AI suggestion preview.
 * - Tab to accept the current AI suggestion.
 * - Enter to send the message.
 * - Emoji picker and file attachment upload to Cloudflare R2 via presigned URLs.
 *
 * @events
 * - `typing:true` is emitted on the first keystroke and kept alive until idle.
 * - `typing:false` is sent ~800 ms after the last change.
 * - AI requests are debounced (~1000 ms) and aborted when input changes.
 */

import { useState, useRef, useEffect } from 'react';
import type { ChangeEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { EmojiPicker } from 'frimousse';
import { API_BASE_URL } from '../config';
import { useLoadingOverlay } from '../hooks/LoadingOverlayProvider';
import { useBanner } from '../hooks/BannerProvider';
import type { ClientPacket } from '../../../shared/types';
import sendMessageIcon from '../assets/icons/send-message.png';
import attachFileIcon from '../assets/icons/attach-file.png';
import selectEmojiIcon from '../assets/icons/select-emoji.png';

/** Public props for the message input. */
interface MessageInputProps {
    /** Authenticated WebSocket instance; `null` while connecting. */
    socket: WebSocket | null;

    /** Active chat key (`"dm:*"` or `"grpCht:*"`). */
    chat: string;

    /** Recent messages for AI context (newest last; capped upstream). */
    recentMessages: RecentMessages[];

    /** Flag indicating whether AI autocompletion is enabled for the user. */
    aiAutocompletionEnabled: boolean;
}

/** Minimal message shape forwarded to the AI endpoint. */
export interface RecentMessages {
    username: string;
    messageContent: string;
    timestamp: number;
}

export function MessageInput({
    socket,
    chat,
    recentMessages,
    aiAutocompletionEnabled,
}: MessageInputProps) {
    /* ───────────────────────────── Composer state ─────────────────────────── */

    /** User input (controlled). */
    const [messageText, setMessageText] = useState('');

    /** Indicates whether a `typing:true` signal is currently active. */
    const [isTyping, setIsTyping] = useState(false);

    /** Timer handle used to emit `typing:false` after short inactivity. */
    const idleTypingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    /* ───────────────────── AI autocompletion (preview layer) ──────────────── */

    /** Current AI suggestion shown overlayed after the input text. */
    const [aiAutocompletionText, setAiAutocompletionText] = useState('');
    /** Debounce timer for the autocompletion request. */
    const aiAutocompletionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** Abort controller for in-flight autocompletion calls. */
    const aiAutocompletionAbort = useRef<AbortController | null>(null);

    /** Latest input value kept in a ref for staleness checks. */
    const messageTextRef = useRef(messageText);
    /** Exact prefix used for the last AI request (prevents race updates). */
    const lastAiAutocompletionTextRef = useRef('');

    /** Native input ref for cursor management and emoji insertion. */
    const messageInputRef = useRef<HTMLInputElement>(null);

    /* ───────────────────────────── Emoji picker state ─────────────────────── */

    /** Emoji picker visibility flag. */
    const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
    /** DOM node used to detect outside clicks for the picker. */
    const emojiPickerRef = useRef<HTMLDivElement>(null);

    /* ───────────────────────────── File attachment state ──────────────────── */

    /** Hidden input used to trigger the OS file picker. */
    const fileAttachmentInputRef = useRef<HTMLInputElement>(null);

    const loadingOverlay = useLoadingOverlay();
    const { showBanner } = useBanner();

    /**
     * Send the current text message.
     *
     * @guards
     * - Ignores blank messages.
     * - Requires an open WebSocket connection.
     * - Enforces a maximum length before sending.
     *
     * @side-effects
     * - Clears input and AI suggestion.
     * - Emits `typing:false` and clears related timers.
     * - Cancels any pending AI request.
     */
    function sendMessage() {
        if (!messageText.trim() || !socket || socket.readyState !== WebSocket.OPEN) return;

        if (messageText.length > 5000) {
            showBanner({ type: 'error', message: 'Your message is too long' });
            return;
        }

        socket.send(
            JSON.stringify({
                type: 'message',
                chat,
                messageContent: messageText,
            } satisfies ClientPacket),
        );

        setMessageText('');
        setAiAutocompletionText('');

        if (isTyping) {
            socket.send(
                JSON.stringify({ type: 'typing', chat, isTyping: false } satisfies ClientPacket),
            );
            setIsTyping(false);
        }
        if (idleTypingTimer.current) {
            clearTimeout(idleTypingTimer.current);
            idleTypingTimer.current = null;
        }
        if (aiAutocompletionTimer.current) {
            clearTimeout(aiAutocompletionTimer.current);
            aiAutocompletionTimer.current = null;
        }
        if (aiAutocompletionAbort.current) {
            aiAutocompletionAbort.current.abort();
            aiAutocompletionAbort.current = null;
        }
        lastAiAutocompletionTextRef.current = '';
    }

    /**
     * Handle input changes:
     * - Starts typing if not already active.
     * - Resets the inactivity timer.
     * - Schedules AI autocompletion when eligible.
     */
    function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
        const nextMessageToComplete = event.target.value;
        setMessageText(nextMessageToComplete);

        if (!isTyping) {
            socket?.send(
                JSON.stringify({ type: 'typing', chat, isTyping: true } satisfies ClientPacket),
            );
            setIsTyping(true);
        }

        restartIdleTimer();
        scheduleAiAutocompletion(nextMessageToComplete);
    }

    /**
     * Keyboard behavior:
     * - Tab: accepts the visible AI suggestion and prevents focus change.
     * - Enter: submits the message if non-empty.
     */
    function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
        // Accept autocompletion with Tab.
        if (event.key === 'Tab' && aiAutocompletionText) {
            event.preventDefault();
            setMessageText((messageText) =>
                acceptAiAutocompletion(messageText, aiAutocompletionText),
            );
            setAiAutocompletionText('');
            return;
        }

        // Send message with Enter.
        if (event.key === 'Enter') {
            if (!messageText.trim()) return;
            event.preventDefault();
            sendMessage();
            return;
        }
    }

    /**
     * Schedule a debounced AI autocompletion request for the provided prefix.
     *
     * @behavior
     * - Clears suggestion on short input (< 3 trimmed chars) or when disabled.
     * - Aborts any in-flight request before issuing a new one.
     * - Ignores responses when the input has changed since dispatch.
     */
    function scheduleAiAutocompletion(messageToComplete: string) {
        if (!aiAutocompletionEnabled) {
            if (aiAutocompletionTimer.current) clearTimeout(aiAutocompletionTimer.current);
            if (aiAutocompletionAbort.current) aiAutocompletionAbort.current.abort();
            setAiAutocompletionText('');
            return;
        }

        // Do not suggest for blank or trivial input.
        if (!messageToComplete || messageToComplete.trim().length < 3) {
            if (aiAutocompletionTimer.current) clearTimeout(aiAutocompletionTimer.current);
            if (aiAutocompletionAbort.current) aiAutocompletionAbort.current.abort();
            setAiAutocompletionText('');
            return;
        }

        // Debounce the network call.
        if (aiAutocompletionTimer.current) clearTimeout(aiAutocompletionTimer.current);
        aiAutocompletionTimer.current = setTimeout(async () => {
            try {
                const token = localStorage.getItem('token');
                if (!token) return;

                // Cancel any previous request before starting a new one.
                if (aiAutocompletionAbort.current) aiAutocompletionAbort.current.abort();
                aiAutocompletionAbort.current = new AbortController();

                lastAiAutocompletionTextRef.current = messageToComplete;

                const response = await fetch(`${API_BASE_URL}/ai-autocomplete`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                        chat,
                        messageToComplete,
                        recentMessages: (recentMessages || []).slice(-25),
                    }),
                    signal: aiAutocompletionAbort.current.signal,
                });

                if (!response.ok) return setAiAutocompletionText('');

                const { aiAutocompletion } = (await response.json()) as {
                    aiAutocompletion?: string;
                };

                // Drop stale results when the input has changed since dispatch.
                if (
                    messageTextRef.current === lastAiAutocompletionTextRef.current &&
                    messageTextRef.current.trim().length >= 3
                ) {
                    setAiAutocompletionText(
                        typeof aiAutocompletion === 'string' ? aiAutocompletion : '',
                    );
                } else {
                    setAiAutocompletionText('');
                }
            } catch {
                // Network errors and aborts are treated as "no suggestion".
                setAiAutocompletionText('');
            }
        }, 1000);
    }

    /**
     * Accept the AI suggestion by appending it to the current input.
     *
     * @param currentMessage Current raw input string.
     * @param aiAutocompletion Suggestion to append.
     * @returns Concatenated string; unchanged when suggestion is empty.
     */
    function acceptAiAutocompletion(currentMessage: string, aiAutocompletion: string) {
        if (!aiAutocompletion) return currentMessage;
        return currentMessage + aiAutocompletion;
    }

    /**
     * Restart the inactivity timer used to emit `typing:false`.
     * The timer fires ~800 ms after the last invocation.
     */
    function restartIdleTimer() {
        if (idleTypingTimer.current) clearTimeout(idleTypingTimer.current);
        idleTypingTimer.current = setTimeout(() => {
            socket?.send(
                JSON.stringify({
                    type: 'typing',
                    chat,
                    isTyping: false,
                } satisfies ClientPacket),
            );
            setIsTyping(false);
            idleTypingTimer.current = null;
        }, 800);
    }

    /** Open the OS file picker for attachments. */
    function clickAttachFile() {
        fileAttachmentInputRef.current?.click();
    }

    /**
     * Handle file selection and perform a 3-step upload:
     * 1) Request a presigned PUT URL from the server.
     * 2) Upload the file directly to R2 using the presigned URL.
     * 3) Commit the object key so the server writes a message and broadcasts it.
     *
     * @guards
     * - Requires an open WebSocket (message fan-out relies on the live channel).
     * - Enforces a 20 MB size limit client-side to align with server constraints.
     */
    async function onPickFileAttachment(event: React.ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || !socket || socket.readyState !== WebSocket.OPEN) return;

        if (file.size > 20 * 1024 * 1024) {
            showBanner({ type: 'error', message: 'Choose a file of less than 20 MB' });
            return;
        }

        const token = localStorage.getItem('token') || '';
        if (!token) return;

        await loadingOverlay.withOverlay(async () => {
            // (1) Start upload: retrieve presigned PUT URL.
            const startUpload = await fetch(`${API_BASE_URL}/start-file-attachment-upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    chat,
                    fileName: file.name,
                    contentType: file.type || 'application/octet-stream',
                    sizeInBytes: file.size,
                }),
            });
            if (!startUpload.ok) {
                const error = await startUpload.json().catch(() => ({}));
                console.error('Failed to start file upload');
                showBanner({
                    type: 'error',
                    message: error.error || 'Failed to upload file',
                });
                return;
            }
            const { uploadUrl, objectKey, publicUrl } = await startUpload.json();

            // (2) Upload directly to R2 using the presigned URL.
            const putToR2 = await fetch(uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': file.type || 'application/octet-stream' },
                body: file,
            });
            if (!putToR2.ok) {
                console.error('Failed to upload file: Check CORS and permissions');
                showBanner({ type: 'error', message: 'Failed to upload file' });
                return;
            }

            // (3) Commit: server writes the message and broadcasts to chat viewers.
            const commitUpload = await fetch(`${API_BASE_URL}/commit-file-attachment-upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    chat,
                    fileName: file.name,
                    sizeInBytes: file.size,
                    contentType: file.type || 'application/octet-stream',
                    objectKey,
                    publicUrl,
                }),
            });
            if (!commitUpload.ok) {
                console.error('Failed to commit file upload');
                showBanner({ type: 'error', message: 'Failed to upload file' });
                return;
            }
        });
    }

    /**
     * Insert an emoji at the current cursor position.
     * Maintains typing state and re-schedules autocompletion as needed.
     */
    function insertEmoji(emoji: string) {
        const messageInput = messageInputRef.current;
        const messageStart = messageInput?.selectionStart ?? messageText.length;
        const messageEnd = messageInput?.selectionEnd ?? messageText.length;

        const messageWithEmoji =
            messageText.slice(0, messageStart) + emoji + messageText.slice(messageEnd);
        setMessageText(messageWithEmoji);

        // Keep typing active and reschedule an AI suggestion if eligible.
        if (!isTyping) {
            socket?.send(
                JSON.stringify({ type: 'typing', chat, isTyping: true } satisfies ClientPacket),
            );
            setIsTyping(true);
        }
        restartIdleTimer();
        scheduleAiAutocompletion(messageWithEmoji);

        // Restore focus and caret just after the inserted emoji (by code units).
        requestAnimationFrame(() => {
            messageInputRef.current?.focus();
            const messagePosition = messageStart + emoji.length;
            messageInputRef.current?.setSelectionRange(messagePosition, messagePosition);
        });
    }

    /**
     * Global listeners for closing the emoji picker:
     * - Outside click closes the picker.
     * - Escape key closes the picker.
     */
    useEffect(() => {
        if (!emojiPickerOpen) return;
        function onMouseDown(event: MouseEvent) {
            if (!emojiPickerRef.current) return;
            if (!emojiPickerRef.current.contains(event.target as Node)) setEmojiPickerOpen(false);
        }
        function onKeyDown(event: KeyboardEvent) {
            if (event.key === 'Escape') setEmojiPickerOpen(false);
        }
        document.addEventListener('mousedown', onMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onMouseDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [emojiPickerOpen]);

    /** Keep the staleness sentinel in sync with the controlled value. */
    useEffect(() => {
        messageTextRef.current = messageText;
    }, [messageText]);

    /**
     * React to changes in AI enablement:
     * - Clears any visible suggestion and cancels pending work when disabled.
     * - Re-schedules a request if enough text is present when enabled.
     */
    useEffect(() => {
        if (!aiAutocompletionEnabled) {
            setAiAutocompletionText('');
            if (aiAutocompletionTimer.current) clearTimeout(aiAutocompletionTimer.current);
            if (aiAutocompletionAbort.current) aiAutocompletionAbort.current.abort();
        } else {
            if (messageText.trim().length >= 3) scheduleAiAutocompletion(messageText);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [aiAutocompletionEnabled]);

    /** Cleanup on unmount: clear timers and abort any pending AI request. */
    useEffect(
        () => () => {
            if (idleTypingTimer.current) clearTimeout(idleTypingTimer.current);
            if (aiAutocompletionTimer.current) clearTimeout(aiAutocompletionTimer.current);
            if (aiAutocompletionAbort.current) aiAutocompletionAbort.current.abort();
        },
        [],
    );

    /* ───────────────────────────────────── Render ─────────────────────────── */

    return (
        <div className="message-composer">
            <div className="message-input-container">
                {/* Underlay mirrors typed text and overlays a faint suggestion when present */}
                <div className="message-input-underlay">
                    <span className="ai-autocompletion-text">{messageText || ' '}</span>
                    {aiAutocompletionEnabled && aiAutocompletionText && (
                        <span>
                            {aiAutocompletionText} <kbd>Tab</kbd>
                        </span>
                    )}
                </div>

                <input
                    ref={messageInputRef}
                    className="message-input"
                    placeholder="Type a message…"
                    value={messageText}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    disabled={!socket || socket.readyState !== WebSocket.OPEN}
                    tabIndex={-1}
                    autoFocus
                />

                <div className="message-input-trailing-icons">
                    {/* File attachment button (opens hidden file input) */}
                    <button
                        type="button"
                        className="message-input-trailing-icon"
                        onMouseDown={(event) => event.preventDefault()} // keep focus on input
                        onClick={clickAttachFile}
                        tabIndex={-1}
                    >
                        <img src={attachFileIcon} draggable={false} />
                    </button>

                    <input
                        ref={fileAttachmentInputRef}
                        type="file"
                        style={{ display: 'none' }}
                        onChange={onPickFileAttachment}
                    />

                    {/* Emoji picker toggle */}
                    <button
                        type="button"
                        className="message-input-trailing-icon"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setEmojiPickerOpen((value) => !value)}
                        tabIndex={-1}
                    >
                        <img src={selectEmojiIcon} draggable={false} />
                    </button>
                </div>

                {/* Emoji picker popover */}
                <div
                    ref={emojiPickerRef}
                    className={`emoji-picker-container ${emojiPickerOpen && 'show-emoji-picker'}`}
                >
                    <EmojiPicker.Root
                        className="emoji-picker-root"
                        onEmojiSelect={({ emoji }) => insertEmoji(emoji)}
                        sticky={false}
                    >
                        <EmojiPicker.Search
                            className="emoji-picker-search"
                            placeholder="Search emojis…"
                            tabIndex={-1}
                        />
                        <EmojiPicker.Viewport className="emoji-picker-viewport">
                            <EmojiPicker.Loading className="emoji-picker-loading">
                                Loading…
                            </EmojiPicker.Loading>
                            <EmojiPicker.Empty className="emoji-picker-empty">
                                No emojis found
                            </EmojiPicker.Empty>
                            <EmojiPicker.List
                                className="emoji-picker-list"
                                components={{
                                    CategoryHeader: ({ category, ...props }) => (
                                        <div className="emoji-picker-category-header" {...props}>
                                            {category.label}
                                        </div>
                                    ),
                                    Row: ({ children, ...props }) => (
                                        <div className="emoji-picker-row" {...props}>
                                            {children}
                                        </div>
                                    ),
                                    Emoji: ({ emoji, ...props }) => (
                                        <button className="emoji-picker-button" {...props}>
                                            {emoji.emoji}
                                        </button>
                                    ),
                                }}
                            />
                        </EmojiPicker.Viewport>
                    </EmojiPicker.Root>
                </div>
            </div>

            {/* Send button (disabled for blank input or disconnected socket) */}
            <button
                type="button"
                className="send-message-button"
                disabled={!messageText.trim() || !socket || socket.readyState !== WebSocket.OPEN}
                onMouseDown={(event) => event.preventDefault()}
                onClick={sendMessage}
                tabIndex={-1}
            >
                <img src={sendMessageIcon} draggable={false} />
            </button>
        </div>
    );
}
