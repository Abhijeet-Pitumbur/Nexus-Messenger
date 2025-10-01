// client/src/components/CurrentChatPane.tsx

/**
 * Nexus Messenger — Current chat pane (messages, header, composer).
 *
 * @overview
 * Renders the main conversation surface for the selected chat:
 * - Header with chat name, presence/typing indicators, and options.
 * - Scrollable message history with grouping, timestamps, and read receipts.
 * - Message composer with optional AI autocompletion (provided via parent props).
 * - Actions to delete a DM or leave a group.
 *
 * @data-flow
 * - Messages are provided by the parent; this component does not fetch history.
 * - Delete/leave actions call HTTP endpoints and optimistically update the sidebar
 *   via parent setters; the server also broadcasts authoritative updates.
 */

import ReactDOM from 'react-dom';
import { useState } from 'react';
import Lottie from 'lottie-react';
import { API_BASE_URL } from '../config';
import { useBanner } from '../hooks/BannerProvider';
import type { ChatInfo } from '../../../shared/types';
import { MessageInput } from './MessageInput';
import { useModal } from '../hooks/useModal';
import { usePopover } from '../hooks/usePopover';
import welcomeAnimation from '../assets/welcome-animation.json';
import wavingHandAnimation from '../assets/waving-hand-animation.png';
import defaultGroupPicture from '../assets/default-profile-pictures/group-picture.png';
import readReceiptIcon from '../assets/icons/read-receipt.png';
import downloadFileAttachmentIcon from '../assets/icons/download-file-attachment.png';
import moreOptionsIcon from '../assets/icons/more-options.png';
import changeGroupPictureIcon from '../assets/icons/change-group-picture.png';
import leaveGroupIcon from '../assets/icons/leave-group.png';
import deleteChatIcon from '../assets/icons/delete-chat.png';
import cancelIcon from '../assets/icons/cancel.png';

type AnyRef<T> = React.RefObject<T | null> | React.RefObject<T | null>;

/**
 * Canonical client-side message shape (post-parse from server `"message"` packet).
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

/**
 * Props for the current chat pane.
 *
 * @property myUsername                  Display name of the authenticated user.
 * @property currentChat                 Chat key currently opened (or null for placeholder).
 * @property sidebarChats                Sidebar entries used for names and images.
 *
 * @property currentMessages             Chronological message list for the active chat.
 * @property messagesListRef             Ref to the scroll container for auto-scroll behavior.
 * @property lastReadByThem              Map of chat key → their read watermark.
 *
 * @property typingSubline               Header subline text when someone is typing.
 * @property otherParticipantStatus      Presence and last-seen info for DMs.
 * @property groupMembers                Member list for group chats.
 *
 * @property socket                      Live WebSocket instance (or null while switching).
 * @property messagesForAiAutocompletion Recent messages trimmed for AI context.
 *
 * @property groupPictureInputRef        Hidden file input for group picture changes.
 * @property onPickGroupPicture          Handler for group picture file selection.
 * @property clickChangeGroupPicture     Programmatic click to open the hidden input.
 *
 * @property getDefaultProfilePicture    Helper that resolves default avatars for DMs.
 * @property formatTimestamp             Helper to format timestamps for UI.
 * @property isGroup                     Type guard for group chat keys.
 * @property getOtherDmParticipant       Helper to resolve the other DM participant.
 *
 * @property setCurrentChat              Setter to close the chat after destructive actions.
 * @property setSidebarChats             Setter to update the chat list after actions.
 * @property aiAutocompletionEnabled     Whether AI inline completion is enabled.
 */
interface CurrentChatPaneProps {
    myUsername: string;
    currentChat: string | null;
    sidebarChats: ChatInfo[];

    currentMessages: Message[];
    messagesListRef: AnyRef<HTMLDivElement>;
    lastReadByThem: Record<string, number>;

    typingSubline: string;
    otherParticipantStatus: { username: string; isOnline: boolean; lastSeen?: number } | null;
    groupMembers: string[];

    socket: WebSocket | null;
    messagesForAiAutocompletion: Array<{
        username: string;
        messageContent: string;
        timestamp: number;
    }>;

    groupPictureInputRef: AnyRef<HTMLInputElement>;
    onPickGroupPicture: (event: React.ChangeEvent<HTMLInputElement>) => void;
    clickChangeGroupPicture: () => void;

    getDefaultProfilePicture: (username: string) => string;
    formatTimestamp: (ts: number) => string;
    isGroup: (chat: string | null) => chat is string;
    getOtherDmParticipant: (chat: string, myUsername: string) => string;

    setCurrentChat: React.Dispatch<React.SetStateAction<string | null>>;
    setSidebarChats: React.Dispatch<React.SetStateAction<ChatInfo[]>>;
    aiAutocompletionEnabled: boolean;
}

/**
 * Conversation pane component for the selected chat.
 */
export function CurrentChatPane(props: CurrentChatPaneProps) {
    const {
        myUsername,
        currentChat,
        sidebarChats,
        currentMessages,
        messagesListRef,
        lastReadByThem,
        typingSubline,
        otherParticipantStatus,
        groupMembers,
        socket,
        messagesForAiAutocompletion,
        groupPictureInputRef,
        onPickGroupPicture,
        clickChangeGroupPicture,
        getDefaultProfilePicture,
        formatTimestamp,
        isGroup,
        getOtherDmParticipant,
        setCurrentChat,
        setSidebarChats,
        aiAutocompletionEnabled,
    } = props;

    // UI state for the options menu and confirmation modals.
    const chatOptionsPopover = usePopover();
    const deleteChatModal = useModal();
    const leaveGroupModal = useModal();

    // Submit-state guards for destructive actions.
    const [isDeletingChat, setIsDeletingChat] = useState(false);
    const [isLeavingGroup, setIsLeavingGroup] = useState(false);

    // Modal for viewing the profile/group picture in a larger size.
    const viewProfilePictureModal = useModal();

    // Resolve the header picture URL for the current chat (group or DM).
    const profilePictureSrc =
        currentChat && isGroup(currentChat)
            ? (() => {
                  const sidebarChat = sidebarChats.find(
                      (chatItem) => chatItem.chat === currentChat,
                  );
                  return sidebarChat?.profilePictureUrl || defaultGroupPicture;
              })()
            : (() => {
                  if (!currentChat) return '';
                  const sidebarChat = sidebarChats.find(
                      (chatItem) => chatItem.chat === currentChat,
                  );
                  const otherParticipant =
                      sidebarChat?.name || getOtherDmParticipant(currentChat, myUsername);
                  return (
                      sidebarChat?.profilePictureUrl || getDefaultProfilePicture(otherParticipant)
                  );
              })();

    const { showBanner } = useBanner();

    /**
     * Delete the current DM permanently for both participants.
     * No-op for groups (guarded by caller).
     */
    async function handleDeleteChat() {
        if (!currentChat || isGroup(currentChat)) return;

        const token = localStorage.getItem('token');
        if (!token) {
            return;
        }

        try {
            setIsDeletingChat(true);
            const response = await fetch(`${API_BASE_URL}/delete-chat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ chat: currentChat }),
            });

            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                showBanner({ type: 'error', message: data.error || 'Failed to delete chat' });
                return;
            }

            // Optimistically remove from sidebar and close the pane.
            setSidebarChats((previous) =>
                previous.filter((chatItem) => chatItem.chat !== currentChat),
            );
            setCurrentChat(null);

            deleteChatModal.close();
            showBanner({ type: 'info', message: 'Successfully deleted the chat' });
        } finally {
            setIsDeletingChat(false);
        }
    }

    /**
     * Leave the current group. Removes membership, unread state, and sidebar entry.
     * No-op for DMs (guarded by caller).
     */
    async function handleLeaveGroup() {
        if (!currentChat || !isGroup(currentChat)) return;

        const token = localStorage.getItem('token');
        if (!token) {
            return;
        }

        try {
            setIsLeavingGroup(true);
            const response = await fetch(`${API_BASE_URL}/leave-group`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ chat: currentChat }),
            });

            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                showBanner({ type: 'error', message: data.error || 'Failed to leave group' });
                return;
            }

            // Optimistically remove from sidebar and close the pane.
            setSidebarChats((previous) =>
                previous.filter((chatItem) => chatItem.chat !== currentChat),
            );
            setCurrentChat(null);

            leaveGroupModal.close();
            showBanner({ type: 'info', message: 'Successfully left the group' });
        } finally {
            setIsLeavingGroup(false);
        }
    }

    return (
        <>
            <main className="current-chat-pane chats-pane">
                {/* Placeholder when no chat is selected. */}
                {!currentChat ? (
                    <div className="current-chat-placeholder">
                        <div className="placeholder-container">
                            <div className="placeholder-animation-container">
                                <Lottie
                                    animationData={welcomeAnimation}
                                    loop
                                    autoplay
                                    className="welcome-animation"
                                />
                            </div>
                            <h2 className="placeholder-headline">Let&apos;s get connected!</h2>
                            <p className="placeholder-subheadline">
                                Select a chat on the left or start a new one.
                            </p>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Header: avatar, name, subline (typing/presence/members), and options. */}
                        <header className="current-chat-header">
                            <button
                                type="button"
                                className="view-profile-picture-button"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={viewProfilePictureModal.open}
                                tabIndex={-1}
                            >
                                <img
                                    className="profile-picture medium-profile-picture"
                                    src={profilePictureSrc}
                                    draggable={false}
                                />
                            </button>

                            <div className="current-chat-header-text">
                                <h2 className="current-chat-name">
                                    {sidebarChats.find((chatItem) => chatItem.chat === currentChat)
                                        ?.name ?? currentChat}
                                </h2>

                                {/* Subline shows typing if active; otherwise presence (DM) or member list (group). */}
                                <div
                                    className={`current-chat-subheadline ${typingSubline ? 'typing-indicator' : ''}`}
                                >
                                    {typingSubline ? (
                                        <span>{typingSubline}</span>
                                    ) : (
                                        <>
                                            {!isGroup(currentChat) ? (
                                                otherParticipantStatus ? (
                                                    otherParticipantStatus.isOnline ? (
                                                        <span>online</span>
                                                    ) : otherParticipantStatus.lastSeen ? (
                                                        <span>
                                                            last seen{' '}
                                                            {formatTimestamp(
                                                                otherParticipantStatus.lastSeen,
                                                            )}
                                                        </span>
                                                    ) : (
                                                        <span>checking status…</span>
                                                    )
                                                ) : (
                                                    <span>checking status…</span>
                                                )
                                            ) : (
                                                <span>
                                                    {groupMembers.length
                                                        ? [...groupMembers].sort().join(', ')
                                                        : 'loading members…'}
                                                </span>
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>

                            {/* Chat options popover: DM delete or group picture / leave. */}
                            <div className="popover-anchor" ref={chatOptionsPopover.anchorRef}>
                                <button
                                    type="button"
                                    className="more-options-button"
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={chatOptionsPopover.toggle}
                                    tabIndex={-1}
                                >
                                    <img src={moreOptionsIcon} draggable={false} />
                                </button>
                                <div
                                    className={`popover-container ${chatOptionsPopover.isOpen ? 'show-popover' : ''}`}
                                    ref={chatOptionsPopover.containerRef}
                                >
                                    <div className="popover-content">
                                        {isGroup(currentChat) ? (
                                            <>
                                                <button
                                                    className="popover-item"
                                                    onClick={() => {
                                                        chatOptionsPopover.close();
                                                        // Delay to allow popover close animation before opening file picker.
                                                        setTimeout(
                                                            () => clickChangeGroupPicture(),
                                                            0,
                                                        );
                                                    }}
                                                    tabIndex={-1}
                                                >
                                                    <img
                                                        className="popover-item-icon"
                                                        src={changeGroupPictureIcon}
                                                        draggable={false}
                                                    />
                                                    <span className="popover-item-label">
                                                        Change group picture
                                                    </span>
                                                </button>

                                                {/* Hidden input for group picture selection. */}
                                                <input
                                                    ref={groupPictureInputRef}
                                                    type="file"
                                                    accept="image/png,image/jpeg,image/webp"
                                                    style={{ display: 'none' }}
                                                    onChange={onPickGroupPicture}
                                                />

                                                <button
                                                    className="popover-item"
                                                    onClick={() => {
                                                        chatOptionsPopover.close();
                                                        setTimeout(() => {
                                                            leaveGroupModal.open();
                                                        }, 0);
                                                    }}
                                                    tabIndex={-1}
                                                >
                                                    <img
                                                        className="popover-item-icon"
                                                        src={leaveGroupIcon}
                                                        draggable={false}
                                                    />
                                                    <span className="popover-item-label">
                                                        Leave group
                                                    </span>
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                className="popover-item"
                                                onClick={() => {
                                                    chatOptionsPopover.close();
                                                    setTimeout(() => {
                                                        deleteChatModal.open();
                                                    }, 0);
                                                }}
                                                tabIndex={-1}
                                            >
                                                <img
                                                    className="popover-item-icon"
                                                    src={deleteChatIcon}
                                                    draggable={false}
                                                />
                                                <span className="popover-item-label">
                                                    Delete chat
                                                </span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </header>

                        {/* Message list with author grouping and timestamps. */}
                        <div ref={messagesListRef} className="current-chat-messages" tabIndex={-1}>
                            {currentMessages.length === 0 ? (
                                // Empty conversation placeholder for a newly opened chat.
                                <div className="current-chat-placeholder">
                                    <div className="placeholder-container">
                                        <div className="placeholder-animation-container">
                                            <img
                                                src={wavingHandAnimation}
                                                className="waving-hand-animation"
                                                draggable={false}
                                            />
                                        </div>
                                        <h2 className="placeholder-headline">
                                            Say &quot;Hi!&quot;
                                        </h2>
                                        <p className="placeholder-subheadline">
                                            {isGroup(currentChat)
                                                ? 'Start your conversation with the group.'
                                                : `Start your conversation with ${getOtherDmParticipant(currentChat, myUsername)}.`}
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <ul className="list-of-messages">
                                    {currentMessages.map((message, index) => {
                                        const isMyMessage = message.username === myUsername;
                                        const htmlClass = isMyMessage
                                            ? 'my-message'
                                            : 'their-message';

                                        // Compute adjacency to group bubbles by author.
                                        const previousMessage = currentMessages[index - 1];
                                        const nextMessage = currentMessages[index + 1];
                                        const isFirstMessageOfBlock =
                                            !previousMessage ||
                                            previousMessage.username !== message.username;
                                        const isLastMessageOfBlock =
                                            !nextMessage ||
                                            nextMessage.username !== message.username;

                                        return (
                                            <li
                                                key={message.id}
                                                className={`message ${htmlClass} ${isFirstMessageOfBlock ? 'first-message-of-block' : ''} ${isLastMessageOfBlock ? 'last-message-of-block' : ''}`}
                                            >
                                                {/* In groups, label the start of a block with the author's name (not for own messages). */}
                                                {isFirstMessageOfBlock &&
                                                    !isMyMessage &&
                                                    isGroup(currentChat) && (
                                                        <span className="message-author">
                                                            {message.username}
                                                        </span>
                                                    )}

                                                <div className="message-bubble">
                                                    {/* Render attachment bubble or text bubble. */}
                                                    {message.fileAttachment ? (
                                                        <div className="file-attachment-bubble">
                                                            {(() => {
                                                                // Clicking the icon opens the public URL in a new tab when available.
                                                                const downloadFileAttachment =
                                                                    async () => {
                                                                        if (
                                                                            message.fileAttachment!
                                                                                .publicUrl
                                                                        ) {
                                                                            window.open(
                                                                                message
                                                                                    .fileAttachment!
                                                                                    .publicUrl,
                                                                                '_blank',
                                                                                'noopener,noreferrer',
                                                                            );
                                                                            return;
                                                                        }
                                                                    };
                                                                return (
                                                                    <button
                                                                        className="download-file-attachment-button"
                                                                        onClick={
                                                                            downloadFileAttachment
                                                                        }
                                                                        tabIndex={-1}
                                                                    >
                                                                        <img
                                                                            src={
                                                                                downloadFileAttachmentIcon
                                                                            }
                                                                            draggable={false}
                                                                        />
                                                                    </button>
                                                                );
                                                            })()}
                                                            <div className="file-attachment-metadata">
                                                                <div className="file-attachment-name">
                                                                    {
                                                                        message.fileAttachment
                                                                            .fileName
                                                                    }
                                                                </div>
                                                                <div className="file-attachment-size">
                                                                    {formatFileSize(
                                                                        message.fileAttachment
                                                                            .sizeInBytes,
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <span className="message-content">
                                                            {linkify(message.messageContent || '')}
                                                        </span>
                                                    )}

                                                    <span className="message-timestamp">
                                                        {/* For own messages, show a read checkmark when covered by the watermark. */}
                                                        {isMyMessage &&
                                                            displayReadReceipt(
                                                                message,
                                                                lastReadByThem[currentChat!],
                                                            )}
                                                        {formatTimestamp(message.timestamp)}
                                                    </span>
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>

                        {/* Message composer with optional AI inline completion. */}
                        <MessageInput
                            socket={socket}
                            chat={currentChat}
                            recentMessages={messagesForAiAutocompletion}
                            aiAutocompletionEnabled={aiAutocompletionEnabled}
                        />
                    </>
                )}
            </main>

            {/* Delete DM confirmation modal (portal). */}
            {deleteChatModal.isMounted &&
                ReactDOM.createPortal(
                    <div
                        className={`modal-container ${deleteChatModal.isVisible ? 'show-modal' : ''}`}
                    >
                        <div className="modal-underlay" />
                        <div className="modal">
                            <button
                                type="button"
                                className="modal-close-button"
                                onClick={deleteChatModal.close}
                                tabIndex={-1}
                            >
                                <img src={cancelIcon} draggable={false} />
                            </button>
                            <h2 className="modal-title">Delete chat?</h2>
                            <div className="modal-content">
                                <p>
                                    Are you sure you want to delete this chat?
                                    <br />
                                    This will permanently delete it for all participants.
                                </p>
                            </div>

                            <div className="modal-action-buttons">
                                <button
                                    type="button"
                                    className="form-button form-secondary-button"
                                    onClick={deleteChatModal.close}
                                >
                                    No, cancel
                                </button>
                                <button
                                    type="button"
                                    className="form-button form-primary-button"
                                    onClick={handleDeleteChat}
                                    disabled={isDeletingChat}
                                >
                                    {isDeletingChat ? 'Deleting…' : 'Yes, delete'}
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}

            {/* Leave group confirmation modal (portal). */}
            {leaveGroupModal.isMounted &&
                ReactDOM.createPortal(
                    <div
                        className={`modal-container ${leaveGroupModal.isVisible ? 'show-modal' : ''}`}
                    >
                        <div className="modal-underlay" />
                        <div className="modal">
                            <button
                                type="button"
                                className="modal-close-button"
                                onClick={leaveGroupModal.close}
                                tabIndex={-1}
                            >
                                <img src={cancelIcon} draggable={false} />
                            </button>
                            <h2 className="modal-title">Leave group?</h2>
                            <div className="modal-content">
                                <p>
                                    Are you sure you want to leave this group?
                                    <br />
                                    You will permanently lose access to all its messages.
                                </p>
                            </div>

                            <div className="modal-action-buttons">
                                <button
                                    type="button"
                                    className="form-button form-secondary-button"
                                    onClick={leaveGroupModal.close}
                                >
                                    No, cancel
                                </button>
                                <button
                                    type="button"
                                    className="form-button form-primary-button"
                                    onClick={handleLeaveGroup}
                                    disabled={isLeavingGroup}
                                >
                                    {isLeavingGroup ? 'Leaving…' : 'Yes, leave'}
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}

            {/* Enlarged profile/group picture modal (portal). */}
            {viewProfilePictureModal.isMounted &&
                ReactDOM.createPortal(
                    <div
                        className={`modal-container ${viewProfilePictureModal.isVisible ? 'show-modal' : ''}`}
                    >
                        <div className="modal-underlay" onClick={viewProfilePictureModal.close} />
                        <div className="modal profile-picture-modal">
                            <button
                                type="button"
                                className="modal-close-button"
                                onClick={viewProfilePictureModal.close}
                                tabIndex={-1}
                            >
                                <img src={cancelIcon} draggable={false} />
                            </button>
                            <h2 className="modal-title">
                                {sidebarChats.find((chatItem) => chatItem.chat === currentChat)
                                    ?.name ?? currentChat}
                            </h2>
                            <div className="modal-content">
                                <img
                                    className="profile-picture large-profile-picture"
                                    src={profilePictureSrc}
                                    draggable={false}
                                />
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}
        </>
    );
}

/**
 * Convert plain-text URLs to clickable anchors.
 *
 * @param text Raw message text.
 * @returns    Array of strings and <a> elements (ready to render).
 */
function linkify(text: string) {
    if (!text) return [''];

    // For splitting: capture the URL so it’s returned in the parts.
    const urlPattern = /(https?:\/\/[^\s<>'")\]]+)/gi;

    // For exact-match checks on split parts (non-global to avoid last index bleed).
    const isUrl = /^(https?:\/\/[^\s<>'")\]]+)$/i;

    return text.split(urlPattern).map((part, i) =>
        isUrl.test(part) ? (
            <a
                key={i}
                href={part}
                target="_blank"
                rel="noopener noreferrer"
                className="linkified-url"
            >
                {part}
            </a>
        ) : (
            part
        ),
    );
}

/**
 * Render a read receipt icon for a message owned by the current user when the
 * supplied watermark confirms it was read.
 *
 * @param message       Message authored by the current user.
 * @param readTimestamp Read watermark for the other participant(s).
 * @returns             Read-receipt icon element or null when not applicable.
 */
function displayReadReceipt(message: Message, readTimestamp: number | undefined) {
    if (!readTimestamp || message.timestamp > readTimestamp) return null;
    return <img src={readReceiptIcon} className="read-receipt-icon" draggable={false} />;
}

/**
 * Format a file size in bytes using IEC units.
 *
 * @param number Size in bytes.
 * @returns      Human-readable string (e.g., "42 KB").
 */
function formatFileSize(number: number) {
    if (!number) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(number) / Math.log(1024)));
    return `${Math.ceil(number / Math.pow(1024, i))} ${units[i]}`;
}
