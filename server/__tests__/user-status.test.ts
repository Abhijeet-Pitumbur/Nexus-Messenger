// server/__tests__/user-status.test.ts

/**
 * Nexus Messenger — User status API tests.
 *
 * @scope
 * Validate `/get-user-status` for unknown users and presence detection based on
 * in-memory WebSocket connections.
 *
 * @cases
 * - Returns 404 for an unknown username.
 * - Returns `isOnline: true` when a socket exists for the user.
 */

import request from 'supertest';
// eslint-disable-next-line import/no-unresolved
import { httpServer } from '../src/http';
// eslint-disable-next-line import/no-unresolved
import { connectRedis, redis } from '../src/redis';
// eslint-disable-next-line import/no-unresolved
import { allSockets } from '../src/index';

type DummySocket = { user?: { id: string; username: string }; send: (msg: string) => void };

beforeAll(async () => {
    await connectRedis();
    await redis.flushDb();
});

afterAll(async () => {
    await redis.quit();
});

/**
 * Create a user and return both the token and resolved internal user id.
 */
async function createUser(username: string, password: string) {
    const response = await request(httpServer)
        .post('/create-account')
        .send({ username, password })
        .expect(200);
    const userId = await redis.get(`username:${username.toLowerCase()}`);
    return { token: response.body.token as string, userId: userId as string };
}

describe('GET /get-user-status', () => {
    it('404 for unknown user', async () => {
        await request(httpServer).get('/get-user-status').query({ username: 'Kilo' }).expect(404);
    });

    it('sets online=true when socket exists', async () => {
        const { userId } = await createUser('Lima', 'lima123');

        // Initially offline.
        const offline = await request(httpServer)
            .get('/get-user-status')
            .query({ username: 'Lima' })
            .expect(200);
        expect(offline.body.isOnline).toBe(false);

        // Register a minimal socket-like object to simulate an active connection.
        const dummySocket: DummySocket = {
            user: { id: userId, username: 'Lima' },
            send: () => {},
        };

        // Use a widened type to avoid depending on a full WebSocket implementation.
        const sockets = allSockets as unknown as Set<unknown>;
        sockets.add(dummySocket as unknown);

        const online = await request(httpServer)
            .get('/get-user-status')
            .query({ username: 'Lima' })
            .expect(200);
        expect(online.body.isOnline).toBe(true);

        // Cleanup simulated connection.
        sockets.delete(dummySocket as unknown);
    });
});
