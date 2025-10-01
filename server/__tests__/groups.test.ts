// server/__tests__/groups.test.ts

/**
 * Nexus Messenger — Groups API tests.
 *
 * @scope
 * Exercise the full group lifecycle and access control checks.
 *
 * @cases
 * - Create a group and verify membership list.
 * - Leave a group as multiple members; ensure cleanup when the last member leaves.
 * - Enforce membership for `/get-group-members` access.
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

/**
 * Create a user and return the issued JWT for subsequent authenticated requests.
 */
async function createUser(username: string, password: string) {
    const response = await request(httpServer).post('/create-account').send({ username, password });
    return response.body.token as string;
}

describe('Groups API endpoints', () => {
    it('create, list members, leave, and cleanup', async () => {
        const tokenCharlie = await createUser('Charlie', 'charlie123');
        const tokenDelta = await createUser('Delta', 'delta123');
        const tokenEcho = await createUser('Echo', 'echo123');

        const create = await request(httpServer)
            .post('/create-group')
            .set('Authorization', `Bearer ${tokenCharlie}`)
            .send({ name: 'Triplets', members: ['Delta', 'Echo'] })
            .expect(200);

        const chat: string = create.body.chat;
        expect(chat.startsWith('grpCht:')).toBe(true);
        const groupId = chat.slice(7);

        const initialList = await request(httpServer)
            .get('/get-group-members')
            .set('Authorization', `Bearer ${tokenCharlie}`)
            .query({ chat })
            .expect(200);
        expect(new Set(initialList.body.members)).toEqual(new Set(['Charlie', 'Delta', 'Echo']));

        await request(httpServer)
            .post('/leave-group')
            .set('Authorization', `Bearer ${tokenDelta}`)
            .send({ chat })
            .expect(200);

        const listAfterLeave = await request(httpServer)
            .get('/get-group-members')
            .set('Authorization', `Bearer ${tokenCharlie}`)
            .query({ chat })
            .expect(200);
        expect(new Set(listAfterLeave.body.members)).toEqual(new Set(['Charlie', 'Echo']));

        await request(httpServer)
            .post('/leave-group')
            .set('Authorization', `Bearer ${tokenEcho}`)
            .send({ chat })
            .expect(200);

        await request(httpServer)
            .post('/leave-group')
            .set('Authorization', `Bearer ${tokenCharlie}`)
            .send({ chat })
            .expect(200);

        // Ensure Redis keys were removed when the last member left.
        const membersKey = `grpMembers:${groupId}`;
        const infoKey = `grpInfo:${groupId}`;
        expect(await redis.exists(membersKey)).toBe(0);
        expect(await redis.exists(infoKey)).toBe(0);
    });

    it('enforces membership on /get-group-members', async () => {
        const tokenFoxtrot = await createUser('Foxtrot', 'foxtrot123');
        const tokenGolf = await createUser('Golf', 'golf123');
        await createUser('Hotel', 'hotel123');
        await createUser('India', 'india123');

        const create = await request(httpServer)
            .post('/create-group')
            .set('Authorization', `Bearer ${tokenFoxtrot}`)
            .send({ name: 'Quadruplets', members: ['Golf', 'Hotel', 'India'] })
            .expect(200);

        const chat = create.body.chat as string;

        // Member can list group members.
        await request(httpServer)
            .get('/get-group-members')
            .set('Authorization', `Bearer ${tokenGolf}`)
            .query({ chat })
            .expect(200);

        // Non-member is forbidden.
        const tokenJuliett = await createUser('Juliett', 'juliett123');
        await request(httpServer)
            .get('/get-group-members')
            .set('Authorization', `Bearer ${tokenJuliett}`)
            .query({ chat })
            .expect(403);
    });
});
