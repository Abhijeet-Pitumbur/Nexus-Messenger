// server/__tests__/chats.test.ts

/**
 * Nexus Messenger — Chats API tests.
 *
 * @scope
 * Validate authentication requirements and the initial state of `/get-chats`.
 *
 * @cases
 * - 401 when Authorization header is missing.
 * - 401 when token is invalid.
 * - 200 with an empty `chats` array for a newly created account.
 */

import request from 'supertest';
// eslint-disable-next-line import/no-unresolved
import { httpServer } from '../src/http';
// eslint-disable-next-line import/no-unresolved
import { connectRedis, redis } from '../src/redis';

beforeAll(async () => {
    await connectRedis();
    await redis.flushDb();
});

afterAll(async () => {
    await redis.quit();
});

describe('Chats API endpoints', () => {
    it('rejects requests without a Bearer token', async () => {
        await request(httpServer).get('/get-chats').expect(401);
    });

    it('rejects requests with an invalid token', async () => {
        await request(httpServer)
            .get('/get-chats')
            .set('Authorization', 'Bearer invalidDummyToken')
            .expect(401);
    });

    it('returns an empty chats array for a newly created user', async () => {
        const username = 'Bravo';
        const password = 'bravo123';
        const createAccount = await request(httpServer)
            .post('/create-account')
            .send({ username, password })
            .expect(200);
        const token: string = createAccount.body.token;

        const response = await request(httpServer)
            .get('/get-chats')
            .set('Authorization', `Bearer ${token}`)
            .expect(200);

        expect(response.body).toHaveProperty('chats');
        expect(Array.isArray(response.body.chats)).toBe(true);
        expect(response.body.chats.length).toBe(0);
    });
});
