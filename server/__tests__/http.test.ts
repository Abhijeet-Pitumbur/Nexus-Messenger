// server/__tests__/http.test.ts

/**
 * Nexus Messenger — Authentication HTTP API tests.
 *
 * @scope
 * Validate account creation and sign-in flows, including error handling for
 * duplicate usernames and incorrect passwords.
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

describe('Authentication HTTP endpoints', () => {
    const username = 'Alfa';
    const password = 'alfa123';

    it('POST /create-account returns 200 and a token', async () => {
        const response = await request(httpServer)
            .post('/create-account')
            .send({ username, password })
            .expect(200);
        expect(response.body).toHaveProperty('token');
    });

    it('POST /create-account again returns 409 (username taken)', async () => {
        await request(httpServer).post('/create-account').send({ username, password }).expect(409);
    });

    it('POST /sign-in with valid credentials returns 200 and a token', async () => {
        const response = await request(httpServer)
            .post('/sign-in')
            .send({ username, password })
            .expect(200);
        expect(response.body).toHaveProperty('token');
    });

    it('POST /sign-in with an incorrect password returns 401', async () => {
        await request(httpServer)
            .post('/sign-in')
            .send({ username, password: 'wrongDummyPassword' })
            .expect(401);
    });
});
