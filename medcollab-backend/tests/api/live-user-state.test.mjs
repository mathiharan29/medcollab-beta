// VOCLE-811 shape, locally: the API runs in its own process; the account is
// deactivated and then deleted DIRECTLY in the database from another process
// (as an admin script or the Atlas console would). The very next call with a
// still-valid JWT must be refused. Guards against any in-process user cache.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { api, doctor } from './lib.mjs';

const require = createRequire(import.meta.url);
const mongoose = require('../../node_modules/mongoose');

const uri = process.env.VOCLE_MONGO_URI;
if (!uri) throw new Error('VOCLE_MONGO_URI (the dev backend database) is required');

const b = await doctor('Live State');
for (let i = 0; i < 3; i++) assert.equal((await api(b.token, 'GET', '/api/users/me')).status, 200);

const conn = await mongoose.createConnection(uri).asPromise();
const users = conn.collection('users');
await users.updateOne({ _id: new mongoose.Types.ObjectId(b.id) }, { $set: { isActive: false } });
const inactive = await api(b.token, 'GET', '/api/users/me');
assert.equal(inactive.status, 401, `deactivated account must be refused at once (got ${inactive.status})`);

await users.updateOne({ _id: new mongoose.Types.ObjectId(b.id) }, { $set: { isActive: true } });
assert.equal((await api(b.token, 'GET', '/api/users/me')).status, 200, 'reactivated account works at once');

await users.deleteOne({ _id: new mongoose.Types.ObjectId(b.id) });
const deleted = await api(b.token, 'GET', '/api/users/me');
assert.equal(deleted.status, 401, `deleted account must be refused at once (got ${deleted.status})`);
await conn.close();
console.log('PASS live user state: deactivate/reactivate/delete apply on the next call');
