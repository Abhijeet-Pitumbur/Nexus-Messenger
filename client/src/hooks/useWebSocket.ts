// client/src/hooks/useWebSocket.ts

/**
 * Nexus Messenger — Authenticated WebSocket connection hook.
 *
 * @overview
 * Establishes a single WebSocket connection for the host component's lifetime.
 * The JWT is sent as the WebSocket subprotocol and validated by the server.
 * Connection state is exposed for UI indicators.
 *
 * @api
 * - `socket`    : Ref containing the current `WebSocket` instance or `null`
 *                 while connecting/unmounted.
 * - `connected` : Boolean indicating `readyState === WebSocket.OPEN`.
 *
 * @lifecycle
 * - Opens on mount and closes on unmount.
 * - Updates `connected` on `open` and `close` events.
 * - Logs transport-level errors to the console for diagnostics.
 */
import { useEffect, useRef, useState } from 'react';
import { WEBSOCKET_URL } from '../config';

export function useWebSocket() {
    /** Holds the current WebSocket instance without causing re-renders. */
    const socketRef = useRef<WebSocket | null>(null);

    /** Reflects whether the connection is currently open. */
    const [connected, setConnected] = useState(false);

    useEffect(() => {
        /** Persisted JWT (empty string when logged out). */
        const token = localStorage.getItem('token') || '';

        /**
         * Open the WebSocket connection.
         * The JWT is supplied via the `protocols` argument and used by the server
         * to authenticate the session.
         */
        const socket = new WebSocket(WEBSOCKET_URL, token);
        socketRef.current = socket;

        // Update connection state on lifecycle events.
        socket.addEventListener('open', () => setConnected(true));
        socket.addEventListener('close', () => setConnected(false));

        // Log low-level transport errors for troubleshooting.
        socket.addEventListener('error', (error) => {
            console.error('WebSocket transport error: ', error);
        });

        // Cleanup: close the socket to release server resources.
        return () => socket.close();
    }, []); // Initialize once per component mount.

    return { socket: socketRef, connected } as const;
}
