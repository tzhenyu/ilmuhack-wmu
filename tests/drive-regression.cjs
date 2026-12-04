/* Offline regression checks: no live Google or Supabase requests. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const crypto = require('node:crypto');

function load(relativePath, mocks = {}, globals = {}) {
  const fileName = path.join(__dirname, '..', relativePath);
  const code = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), { fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => Object.hasOwn(mocks, name) ? mocks[name] : require(name), Buffer, process, URL, URLSearchParams, Request, Response, File, Blob, Date, console, ...globals }, { filename: fileName });
  return module.exports;
}
const next = { NextResponse: { json: (body, options = {}) => Response.json(body, options) } };
const google = { getGoogleAccessToken: async () => 'test-token' };
const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

test('encrypted grant round trips; wrong key and tampering rejected', () => {
  const { sealDriveGrant, unsealDriveGrant } = load('src/lib/google/drive-token.ts', { 'next/headers': {} });
  const secret = crypto.randomBytes(32);
  const grant = { uid: 'user-a', accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt: 12345 };
  const sealed = sealDriveGrant(grant, secret);
  assert.equal(sealed.includes(grant.accessToken), false);
  assert.equal(JSON.stringify(unsealDriveGrant(sealed, secret)), JSON.stringify(grant));
  assert.equal(unsealDriveGrant(sealed, crypto.randomBytes(32)), null);
  const altered = Buffer.from(sealed, 'base64url'); altered[30] ^= 1;
  assert.equal(unsealDriveGrant(altered.toString('base64url'), secret), null);
});

test('stored grant cannot be read by a different signed-in user; cookie is HTTP-only', async () => {
  const secret = crypto.randomBytes(32).toString('base64');
  let saved, opts;
  const jar = { set: (_name, value, options) => { saved = value; opts = options; }, get: () => ({ value: saved }) };
  const { saveDriveGrant, readDriveGrant } = load('src/lib/google/drive-token.ts', { 'next/headers': { cookies: async () => jar } }, { process: { env: { GOOGLE_DRIVE_TOKEN_KEY: secret, NODE_ENV: 'production' } } });
  await saveDriveGrant({ uid: 'user-a', accessToken: 'token', expiresAt: Date.now() + 1000 });
  assert.equal(opts.httpOnly, true); assert.equal(opts.secure, true);
  assert.equal(await readDriveGrant('user-b'), null);
  assert.equal((await readDriveGrant('user-a')).accessToken, 'token');
});

test('refresh token exchanges server-side with configured OAuth client', async () => {
  let called = false, saved = false;
  const { refreshDriveGrant } = load('src/lib/google/drive-token.ts', { 'next/headers': { cookies: async () => ({ set: () => { saved = true; } }) } }, { process: { env: { GOOGLE_DRIVE_TOKEN_KEY: crypto.randomBytes(32).toString('base64'), GOOGLE_DRIVE_CLIENT_ID: 'client-id', GOOGLE_DRIVE_CLIENT_SECRET: 'client-secret' } }, fetch: async (url, options) => { called = true; assert.equal(url,'https://oauth2.googleapis.com/token'); assert.equal(options.body.get('grant_type'),'refresh_token'); assert.equal(options.body.get('refresh_token'),'old-refresh'); return Response.json({access_token:'new-access',expires_in:3600}); } });
  const result = await refreshDriveGrant({ uid:'a', accessToken:'expired', refreshToken:'old-refresh', expiresAt:0 });
  assert.equal(called,true); assert.equal(saved,true); assert.equal(result.accessToken,'new-access'); assert.equal(result.refreshToken,'old-refresh');
});

test('Drive picker includes Google Docs and follows nextPageToken', async () => {
  const calls = [];
  const { GET } = load('src/app/api/drive/list/route.ts', { 'next/server': next, '@/lib/google/drive': google }, { fetch: async (url) => { const params = new URL(url).searchParams; calls.push(params); return Response.json(params.get('pageToken') ? {files:[{id:'d',name:'Doc',mimeType:'application/vnd.google-apps.document'}]} : {files:[{id:'f',name:'Folder',mimeType:'application/vnd.google-apps.folder'}],nextPageToken:'page2'}); } });
  const response = await GET(new Request('http://localhost/api/drive/list?folderId=root'));
  const result = await response.json(); assert.equal(response.status,200); assert.equal(calls.length,2); assert.match(calls[0].get('q'),/application\/vnd.google-apps.document/); assert.equal(result.files[0].isFolder,true); assert.equal(result.files[1].id,'d');
});

test('Drive picker returns actionable unauthorized status with no token', async () => {
  const { GET } = load('src/app/api/drive/list/route.ts', { 'next/server': next, '@/lib/google/drive': {getGoogleAccessToken:async()=>null} });
  const response = await GET(new Request('http://localhost/api/drive/list'));
  assert.equal(response.status,401); assert.match((await response.json()).error,/Reconnect/);
});

test('single-document import writes to the chosen user folder exactly once', async () => {
  const targets = [];
  const supabase = { auth:{getUser:async()=>({data:{user:{id:'user-a'}}})}, storage:{from:()=>({list:async()=>({data:[]}),upload:async(target)=>{targets.push(target);return {error:null};}})} };
  const { POST } = load('src/app/api/drive/sync/route.ts', {'next/server':next,'@/lib/google/drive':google,'@/lib/supabase/server':{createClient:async()=>supabase},'@/lib/extract':{extractAndStore:async()=>({ok:true})}}, {fetch:async(url)=>String(url).includes('fields=')?Response.json({name:'Report.docx',mimeType:docx}):new Response(new Uint8Array([1,2,3]))});
  const response = await POST(new Request('http://localhost/api/drive/sync',{method:'POST',body:JSON.stringify({docId:'d',path:'user-a/Company/Reports'})}));
  assert.equal(response.status,200); assert.equal((await response.json()).synced,1); assert.deepEqual(targets,['user-a/Company/Reports/Report.docx']);
});
