// client/__tests__/MessageInput.test.tsx

/**
 * Nexus Messenger — <MessageInput> unit tests.
 *
 * @purpose
 * Validate keyboard behavior, typing indicators, and message emission for the
 * MessageInput component in isolation.
 *
 * @scenarios
 * - Emits `typing:true` on first keystroke and `typing:false` after the idle timeout.
 * - Sends a `"message"` packet on Enter when the input contains non-whitespace text.
 * - Does not send a message on Enter when the input is blank or whitespace only.
 */

import { render, fireEvent, act } from '@testing-library/react';
import type { ClientPacket } from '../../shared/types';
import { MessageInput } from '../src/components/MessageInput';

/**
 * Mock the loading overlay hook to avoid UI side effects and asynchronous delays.
 */
jest.mock('../src/hooks/LoadingOverlayProvider', () => {
    const show = jest.fn();
    const hide = jest.fn();
    const withOverlay = <T,>(task: () => T | Promise<T>): Promise<T> =>
        Promise.resolve().then(task);
    return { useLoadingOverlay: () => ({ show, hide, withOverlay }) };
});

/**
 * Mock the banner hook to prevent DOM injection and make assertions simpler.
 */
jest.mock('../src/hooks/BannerProvider', () => {
    const showBanner = jest.fn();
    return { useBanner: () => ({ showBanner }) };
});

/**
 * Mock the emoji picker library with minimal DOM stubs so the component can render.
 */
jest.mock('frimousse', () => {
    type DomProps = React.PropsWithChildren<{
        className?: string;
        style?: React.CSSProperties;
        id?: string;
        role?: string;
    }>;

    const Root: React.FC<DomProps & Record<string, unknown>> = ({
        children,
        className,
        style,
        id,
        role,
    }) => (
        <div className={className} style={style} id={id} role={role}>
            {children}
        </div>
    );

    const Viewport: React.FC<DomProps & Record<string, unknown>> = ({
        children,
        className,
        style,
        id,
        role,
    }) => (
        <div className={className} style={style} id={id} role={role}>
            {children}
        </div>
    );

    const Search: React.FC = () => null;
    const Loading: React.FC = () => null;
    const Empty: React.FC = () => null;
    const List: React.FC = () => null;

    return {
        EmojiPicker: { Root, Search, Viewport, Loading, Empty, List },
    };
});

describe('MessageInput component', () => {
    let dummySocket: { send: jest.Mock; readyState: number };

    beforeEach(() => {
        dummySocket = { send: jest.fn(), readyState: WebSocket.OPEN };

        /**
         * Reset fetch between tests to avoid interference from prior mocks.
         * @ts-expect-error intentional: clear global.fetch for tests that do not need it
         */
        // @ts-expect-error intentional: test setup resets fetch
        global.fetch = undefined;
    });

    it('emits typing=true on first keystroke, then typing=false after idle', () => {
        jest.useFakeTimers();

        const { getByPlaceholderText } = render(
            <MessageInput
                socket={dummySocket as unknown as WebSocket}
                chat="dm:Alice:Bob"
                recentMessages={[]}
                aiAutocompletionEnabled={false}
            />,
        );
        const input = getByPlaceholderText('Type a message…');

        // First keystroke → send typing:true exactly once.
        fireEvent.change(input, { target: { value: 'h' } });
        expect(dummySocket.send).toHaveBeenCalledWith(
            JSON.stringify({
                type: 'typing',
                chat: 'dm:Alice:Bob',
                isTyping: true,
            } satisfies ClientPacket),
        );

        dummySocket.send.mockClear();

        // After idle timeout → send typing:false.
        act(() => {
            jest.advanceTimersByTime(800);
        });
        expect(dummySocket.send).toHaveBeenCalledWith(
            JSON.stringify({
                type: 'typing',
                chat: 'dm:Alice:Bob',
                isTyping: false,
            } satisfies ClientPacket),
        );

        jest.useRealTimers();
    });

    it('emits a message packet on Enter when non-empty', () => {
        const { getByPlaceholderText } = render(
            <MessageInput
                socket={dummySocket as unknown as WebSocket}
                chat="dm:Alice:Bob"
                recentMessages={[]}
                aiAutocompletionEnabled={false}
            />,
        );
        const input = getByPlaceholderText('Type a message…');

        fireEvent.change(input, { target: { value: 'hi' } });
        fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

        expect(dummySocket.send).toHaveBeenCalledWith(
            JSON.stringify({
                type: 'message',
                chat: 'dm:Alice:Bob',
                messageContent: 'hi',
            } satisfies ClientPacket),
        );
    });

    it('does not send a message on Enter when empty', () => {
        const { getByPlaceholderText } = render(
            <MessageInput
                socket={dummySocket as unknown as WebSocket}
                chat="dm:Alice:Bob"
                recentMessages={[]}
                aiAutocompletionEnabled={false}
            />,
        );
        const input = getByPlaceholderText('Type a message…');

        fireEvent.change(input, { target: { value: '   ' } });
        fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

        // Only typing events may have been sent; assert the absence of a "message" event.
        expect(
            dummySocket.send.mock.calls.find(([json]) => JSON.parse(json).type === 'message'),
        ).toBeUndefined();
    });
});
