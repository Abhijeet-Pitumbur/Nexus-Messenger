// client/src/components/ChatsSidebarPane.tsx

/**
 * Nexus Messenger — Sidebar (chat list and account actions).
 *
 * @overview
 * Renders the left-side navigation pane that shows the authenticated user's chats
 * (DMs and groups) with previews and unread counts, plus account-level actions:
 * - Start a new DM or group.
 * - Toggle AI message autocompletion.
 * - Change profile picture.
 * - Sign out.
 *
 * @behavior
 * - Selecting a chat updates the currently open chat in the parent.
 * - Unread counts are optimistically cleared locally when a chat is opened; the
 *   server remains the source of truth and will re-sync via `"chats"` packets.
 * - Two modals are used for creating DMs and groups. A popover is used for
 *   account options.
 */

import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom';
import { useBanner } from '../hooks/BannerProvider';
import type { ChatInfo } from '../../../shared/types';
import { useModal } from '../hooks/useModal';
import { usePopover } from '../hooks/usePopover';
import newDirectMessageIcon from '../assets/icons/new-direct-message.png';
import newGroupChatIcon from '../assets/icons/new-group-chat.png';
import newGroupChatLightIcon from '../assets/icons/new-group-chat-light.png';
import newChatIcon from '../assets/icons/new-chat.png';
import defaultGroupPicture from '../assets/default-profile-pictures/group-picture.png';
import moreOptionsIcon from '../assets/icons/more-options.png';
import aiMessageAutocompleteIcon from '../assets/icons/ai-message-autocomplete.png';
import changeProfilePictureIcon from '../assets/icons/change-profile-picture.png';
import signOutIcon from '../assets/icons/sign-out.png';
import cancelIcon from '../assets/icons/cancel.png';

type SidebarChats = ChatInfo[];
type AnyRef<T> = React.RefObject<T | null> | React.RefObject<T | null>;

/**
 * Props for the sidebar pane.
 *
 * @property myUsername                     Display name of the authenticated user.
 * @property connected                      True when the WebSocket is open.
 * @property sidebarChats                   Current chat list as provided by the server.
 * @property setSidebarChats                Setter to update the chat list locally.
 * @property currentChat                    Chat key currently selected (or null).
 * @property setCurrentChat                 Setter to select a chat.
 *
 * @property profilePicture                 URL of the current user's profile picture (or null).
 * @property profilePictureInputRef         Ref to the hidden file input used for uploads.
 * @property onPickProfilePicture           Handler for file input change (triggers upload flow).
 * @property clickChangeProfilePicture      Programmatic click for the hidden file input.
 *
 * @property onCreateNewDm                  Action to create a new DM; returns success flag.
 * @property onCreateNewGroup               Action to create a new group; returns success flag.
 * @property onSignOut                      Optional sign-out handler.
 *
 * @property formatTimestamp                Helper to format timestamps for UI.
 * @property getDefaultProfilePicture       Helper that resolves default avatar for a username.
 *
 * @property aiAutocompletionEnabled        Current AI autocomplete setting.
 * @property onToggleAiAutocompletion       Toggle handler for the AI autocomplete setting.
 */
interface ChatsSidebarPaneProps {
    myUsername: string;
    connected: boolean;
    sidebarChats: SidebarChats;
    setSidebarChats: React.Dispatch<React.SetStateAction<SidebarChats>>;
    currentChat: string | null;
    setCurrentChat: React.Dispatch<React.SetStateAction<string | null>>;

    // profile picture controls
    profilePicture: string | null;
    profilePictureInputRef: AnyRef<HTMLInputElement>;
    onPickProfilePicture: (event: React.ChangeEvent<HTMLInputElement>) => void;
    clickChangeProfilePicture: () => void;

    // actions
    onCreateNewDm: (otherParticipant: string) => Promise<boolean>;
    onCreateNewGroup: (payload: { groupName: string; members: string[] }) => Promise<boolean>;
    onSignOut?: () => void;

    // helpers
    formatTimestamp: (ts: number) => string;
    getDefaultProfilePicture: (username: string) => string;

    aiAutocompletionEnabled: boolean;
    onToggleAiAutocompletion: () => void;
}

/**
 * Sidebar component for chat navigation and account actions.
 */
export function ChatsSidebarPane(props: ChatsSidebarPaneProps) {
    const {
        myUsername,
        connected,
        sidebarChats,
        setSidebarChats,
        currentChat,
        setCurrentChat,
        profilePicture,
        profilePictureInputRef,
        onPickProfilePicture,
        clickChangeProfilePicture,
        onCreateNewDm,
        onCreateNewGroup,
        onSignOut,
        formatTimestamp,
        getDefaultProfilePicture,
        aiAutocompletionEnabled,
        onToggleAiAutocompletion,
    } = props;

    // New DM modal state and form fields.
    const newDmModal = useModal();
    const [newDmUsername, setNewDmUsername] = useState('');

    // New group modal state and form fields.
    const newGroupModal = useModal();
    const [newGroupName, setNewGroupName] = useState('');
    const [newGroupMembers, setNewGroupMembers] = useState(''); // Comma-separated usernames.

    // Prevents duplicate submits for create actions.
    const [isCreatingNewChat, setIsCreatingNewChat] = useState(false);

    const { showBanner } = useBanner();

    /**
     * Handle submission for creating or opening a new DM.
     *
     * @param event Form submission event.
     */
    async function handleSubmitNewDm(event: React.FormEvent) {
        event.preventDefault();
        const otherParticipant = newDmUsername.trim();

        if (!otherParticipant) {
            showBanner({ type: 'error', message: 'Enter a username to chat with' });
            return;
        }

        // Disallow self-DM.
        if (otherParticipant.toLowerCase() === myUsername.toLowerCase()) {
            showBanner({ type: 'error', message: "Enter someone else's username" });
            return;
        }

        setIsCreatingNewChat(true);
        try {
            const responseOk = await onCreateNewDm(otherParticipant);
            if (responseOk) {
                setNewDmUsername('');
                newDmModal.close();
            }
        } finally {
            setIsCreatingNewChat(false);
        }
    }

    /**
     * Handle submission for creating a new group chat.
     *
     * @param event Form submission event.
     */
    async function handleSubmitNewGroup(event: React.FormEvent) {
        event.preventDefault();

        const groupName = newGroupName.trim();
        const members = newGroupMembers
            .split(',')
            .map((member) => member.trim())
            .filter(Boolean);

        if (!groupName && members.length === 0) {
            showBanner({
                type: 'error',
                message: 'Enter a group name and at least 2 other members',
            });
            return;
        }
        if (!groupName) {
            showBanner({ type: 'error', message: 'Enter a group name' });
            return;
        }
        if (members.length < 2) {
            showBanner({ type: 'error', message: 'The group must have at least 2 other members' });
            return;
        }

        setIsCreatingNewChat(true);
        try {
            const responseOk = await onCreateNewGroup({ groupName, members });
            if (responseOk) {
                setNewGroupName('');
                setNewGroupMembers('');
                newGroupModal.close();
            }
        } finally {
            setIsCreatingNewChat(false);
        }
    }

    // Greeting string shown above the username (updates every minute).
    const [greeting, setGreeting] = useState(computeGreeting());
    useEffect(() => {
        const greetingInterval = setInterval(() => setGreeting(computeGreeting()), 60000);
        return () => clearInterval(greetingInterval);
    }, []);

    // Popover for account-level options.
    const accountOptionsPopover = usePopover();

    return (
        <>
            <aside className="chats-sidebar-pane chats-pane">
                {/* Header: profile, presence, and account options. */}
                <header className="chats-sidebar-header">
                    <div className="my-account">
                        <img
                            className="profile-picture small-profile-picture"
                            src={profilePicture || getDefaultProfilePicture(myUsername)}
                            draggable={false}
                        />
                        <div className="my-account-text">
                            {connected ? (
                                <>
                                    <strong className="my-account-headline">{greeting},</strong>
                                    <span className="my-account-username">{myUsername}</span>
                                </>
                            ) : (
                                <>
                                    <span className="my-account-username">{myUsername}</span>
                                    <span className="my-account-offline">Offline</span>
                                </>
                            )}
                        </div>
                    </div>

                    {/* Hidden file input for profile picture changes. */}
                    <input
                        ref={profilePictureInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        style={{ display: 'none' }}
                        onChange={onPickProfilePicture}
                    />

                    {/* Account actions popover: AI toggle, change picture, sign out. */}
                    <div className="popover-anchor" ref={accountOptionsPopover.anchorRef}>
                        <button
                            type="button"
                            className="more-options-button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={accountOptionsPopover.toggle}
                            tabIndex={-1}
                        >
                            <img src={moreOptionsIcon} draggable={false} />
                        </button>
                        <div
                            className={`popover-container ${accountOptionsPopover.isOpen ? 'show-popover' : ''}`}
                            ref={accountOptionsPopover.containerRef}
                        >
                            <div className="popover-content">
                                <button
                                    className="popover-item"
                                    onClick={() => {
                                        onToggleAiAutocompletion();
                                    }}
                                    tabIndex={-1}
                                >
                                    <img
                                        className="popover-item-icon"
                                        src={aiMessageAutocompleteIcon}
                                        draggable={false}
                                    />
                                    <span className="popover-item-label">
                                        AI message autocomplete
                                    </span>
                                    {/* The checkbox is clickable without closing the popover. */}
                                    <label
                                        className="checkbox-container"
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={aiAutocompletionEnabled}
                                            onChange={() => onToggleAiAutocompletion()}
                                        />
                                        <span className="checkmark"></span>
                                    </label>
                                </button>
                                <button
                                    className="popover-item"
                                    onClick={() => {
                                        accountOptionsPopover.close();
                                        // Delay to allow popover close animation before opening file picker.
                                        setTimeout(() => clickChangeProfilePicture(), 0);
                                    }}
                                    tabIndex={-1}
                                >
                                    <img
                                        className="popover-item-icon"
                                        src={changeProfilePictureIcon}
                                        draggable={false}
                                    />
                                    <span className="popover-item-label">
                                        Change profile picture
                                    </span>
                                </button>
                                <button className="popover-item" onClick={onSignOut} tabIndex={-1}>
                                    <img
                                        className="popover-item-icon"
                                        src={signOutIcon}
                                        draggable={false}
                                    />
                                    <span className="popover-item-label">Sign out</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </header>

                {/* Chat list or empty state. */}
                {sidebarChats.length > 0 ? (
                    <>
                        <nav className="list-of-chats">
                            {sidebarChats.map((sidebarChat) => {
                                const isGroup = !!sidebarChat.isGroup;
                                const displayName = sidebarChat.name;
                                const profilePictureSrc = isGroup
                                    ? sidebarChat.profilePictureUrl || defaultGroupPicture
                                    : sidebarChat.profilePictureUrl ||
                                      getDefaultProfilePicture(displayName);

                                return (
                                    <button
                                        key={sidebarChat.chat}
                                        className={`sidebar-chat ${sidebarChat.chat === currentChat ? 'current-sidebar-chat' : ''}`}
                                        tabIndex={-1}
                                        onClick={() => {
                                            setCurrentChat(sidebarChat.chat);
                                            // Optimistically clear unread count locally for immediate feedback.
                                            if (sidebarChat.unreadMessagesCount) {
                                                setSidebarChats((previous) =>
                                                    previous.map((chatItem) =>
                                                        chatItem.chat === sidebarChat.chat
                                                            ? {
                                                                  ...chatItem,
                                                                  unreadMessagesCount: 0,
                                                              }
                                                            : chatItem,
                                                    ),
                                                );
                                            }
                                        }}
                                    >
                                        <img
                                            className="profile-picture small-profile-picture"
                                            src={profilePictureSrc}
                                            draggable={false}
                                        />

                                        <span className="sidebar-chat-name">{displayName}</span>

                                        {/* Last message preview, with "You:" prefix for sent messages. */}
                                        <div
                                            className={`sidebar-chat-preview ${!sidebarChat.latestMessage ? 'sidebar-chat-preview-placeholder' : ''}`}
                                        >
                                            {(() => {
                                                const latestMessage = sidebarChat.latestMessage;
                                                if (!latestMessage) return 'No messages yet';
                                                const isMyMessage =
                                                    latestMessage.username === myUsername;
                                                const messagePrefix = isMyMessage
                                                    ? 'You: '
                                                    : sidebarChat.isGroup
                                                      ? `${latestMessage.username}: `
                                                      : '';
                                                return messagePrefix + latestMessage.messageContent;
                                            })()}
                                        </div>

                                        {/* Timestamp of the last message (empty if none). */}
                                        <span className="sidebar-chat-timestamp">
                                            {sidebarChat.latestMessage
                                                ? formatTimestamp(
                                                      sidebarChat.latestMessage.timestamp,
                                                  )
                                                : ''}
                                        </span>

                                        {/* Unread badge (hidden when zero/undefined). */}
                                        {sidebarChat.unreadMessagesCount ? (
                                            <span className="unread-messages-badge">
                                                {sidebarChat.unreadMessagesCount}
                                            </span>
                                        ) : null}
                                    </button>
                                );
                            })}
                        </nav>

                        {/* Floating action buttons: quick access to DM and group creation. */}
                        <div className="floating-action-buttons">
                            <button
                                className="floating-action-button"
                                onClick={newDmModal.open}
                                tabIndex={-1}
                            >
                                <img src={newDirectMessageIcon} draggable={false} />
                            </button>
                            <button
                                className="floating-action-button"
                                onClick={newGroupModal.open}
                                tabIndex={-1}
                            >
                                <img src={newGroupChatIcon} draggable={false} />
                            </button>
                        </div>
                    </>
                ) : (
                    // Empty state encouraging the user to start a chat.
                    <div className="chats-placeholder-container">
                        <div className="chats-placeholder">
                            <img src={newChatIcon} draggable={false} />
                            <p className="chats-placeholder-text">No chats yet</p>
                        </div>
                        <div className="chats-placeholder-buttons">
                            <button
                                type="button"
                                className="form-button form-primary-button button-with-icon"
                                onClick={newDmModal.open}
                                tabIndex={-1}
                            >
                                <img src={newDirectMessageIcon} draggable={false} />
                                <span>New Direct Message</span>
                            </button>
                            <button
                                type="button"
                                className="form-button form-secondary-button button-with-icon"
                                onClick={newGroupModal.open}
                                tabIndex={-1}
                            >
                                <img src={newGroupChatLightIcon} draggable={false} />
                                <span>New Group Chat</span>
                            </button>
                        </div>
                    </div>
                )}
            </aside>

            {/* New DM Modal (portal). */}
            {newDmModal.isMounted &&
                ReactDOM.createPortal(
                    <div className={`modal-container ${newDmModal.isVisible ? 'show-modal' : ''}`}>
                        <div className="modal-underlay" />
                        <div className="modal">
                            <button
                                type="button"
                                className="modal-close-button"
                                onClick={newDmModal.close}
                                tabIndex={-1}
                            >
                                <img src={cancelIcon} draggable={false} />
                            </button>
                            <h2 className="modal-title">New Direct Message</h2>
                            <form className="modal-content" onSubmit={handleSubmitNewDm}>
                                <div className="form-textfield">
                                    <label className="form-textfield-label">Username</label>
                                    <input
                                        className="form-textfield-input"
                                        placeholder="Username to chat with (e.g., Jerry)"
                                        value={newDmUsername}
                                        onChange={(event) => setNewDmUsername(event.target.value)}
                                        autoFocus
                                    />
                                </div>
                                <div className="modal-action-buttons">
                                    <button
                                        type="button"
                                        className="form-button form-secondary-button"
                                        onClick={newDmModal.close}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        className="form-button form-primary-button"
                                        disabled={isCreatingNewChat}
                                    >
                                        {isCreatingNewChat ? 'Checking…' : 'Start chatting'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>,
                    document.body,
                )}

            {/* New Group Modal (portal). */}
            {newGroupModal.isMounted &&
                ReactDOM.createPortal(
                    <div
                        className={`modal-container ${newGroupModal.isVisible ? 'show-modal' : ''}`}
                    >
                        <div className="modal-underlay" />
                        <div className="modal">
                            <button
                                type="button"
                                className="modal-close-button"
                                onClick={newGroupModal.close}
                                tabIndex={-1}
                            >
                                <img src={cancelIcon} draggable={false} />
                            </button>
                            <h2 className="modal-title">New Group Chat</h2>
                            <form className="modal-content" onSubmit={handleSubmitNewGroup}>
                                <div className="form-textfield">
                                    <label className="form-textfield-label">Group name</label>
                                    <input
                                        className="form-textfield-input"
                                        placeholder="Group name (e.g., Totally Spies ✨)"
                                        value={newGroupName}
                                        onChange={(event) => setNewGroupName(event.target.value)}
                                        autoFocus
                                    />
                                </div>
                                <div className="form-textfield">
                                    <label className="form-textfield-label">
                                        Other group members
                                    </label>
                                    <input
                                        className="form-textfield-input"
                                        placeholder="Usernames (e.g., Sam, Clover, Alex)"
                                        value={newGroupMembers}
                                        onChange={(event) => setNewGroupMembers(event.target.value)}
                                    />
                                </div>
                                <div className="modal-action-buttons">
                                    <button
                                        type="button"
                                        className="form-button form-secondary-button"
                                        onClick={newGroupModal.close}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        className="form-button form-primary-button"
                                        disabled={isCreatingNewChat}
                                    >
                                        {isCreatingNewChat ? 'Creating group…' : 'Create group'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>,
                    document.body,
                )}
        </>
    );
}

/**
 * Compute a friendly greeting based on the provided time.
 *
 * @param date Date instance; defaults to current time.
 * @returns "Good morning" | "Good afternoon" | "Good evening".
 */
function computeGreeting(date = new Date()) {
    const minutes = date.getHours() * 60 + date.getMinutes();
    if (minutes >= 5 * 60 && minutes <= 11 * 60 + 59) return 'Good morning'; // 05:00–11:59
    if (minutes >= 12 * 60 && minutes <= 17 * 60 + 59) return 'Good afternoon'; // 12:00–17:59
    return 'Good evening'; // 18:00–04:59
}
