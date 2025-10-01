// client/__tests__/useWebSocket.test.tsx

/**
 * Nexus Messenger — `useWebSocket` integration tests.
 *
 * @purpose
 * Verify that the hook exposes a reactive `connected` boolean that toggles to
 * `true` when the WebSocket opens and `false` after the connection closes.
 */

import '@testing-library/jest-dom';
import WS from 'jest-websocket-mock';
import { render, screen, waitFor } from '@testing-library/react';
import { useWebSocket } from '../src/hooks/useWebSocket';

function DummyComponent() {
    const { connected } = useWebSocket();
    return <div>{connected ? 'Online' : 'Offline'}</div>;
}

describe('useWebSocket hook', () => {
    let server: WS;

    beforeEach(() => {
        localStorage.setItem('token', 'dummy.jwt.token');
        server = new WS('ws://localhost:3001');
    });

    afterEach(() => {
        WS.clean();
        localStorage.removeItem('token');
    });

    it('sets connected=true after the WebSocket opens', async () => {
        render(<DummyComponent />);
        await waitFor(() => expect(screen.getByText('Online')).toBeInTheDocument());
    });

    it('sets connected=false after the WebSocket closes', async () => {
        render(<DummyComponent />);
        await waitFor(() => expect(screen.getByText('Online')).toBeInTheDocument());

        // Close server; the client should reflect this.
        server.close();
        await waitFor(() => expect(screen.getByText('Offline')).toBeInTheDocument());
    });
});
