import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleAuth, DRIVE_SCOPE, APPDATA_SCOPE } from '../js/sync/google/googleAuth.js';

// Google Identity Services falso: cada requestAccessToken responde na hora, com as permissões
// dadas até agora (como include_granted_scopes faz no Google de verdade).
function fakeGoogle() {
  const granted = new Set([DRIVE_SCOPE]);
  const requests = [];
  let client = null;
  globalThis.google = {
    accounts: {
      oauth2: {
        initTokenClient: (options) => {
          client = { ...options, requestAccessToken: (params) => {
            requests.push(params);
            if (params.scope) for (const scope of params.scope.split(' ')) granted.add(scope);
            queueMicrotask(() => client.callback({ access_token: `t${requests.length}`, expires_in: 3600, scope: [...granted].join(' ') }));
          } };
          return client;
        },
        hasGrantedAllScopes: (response, ...scopes) => scopes.every((scope) => response.scope.split(' ').includes(scope)),
      },
    },
  };
  return { requests };
}

function authWithFakeGoogle() {
  const fake = fakeGoogle();
  const auth = createGoogleAuth({ clientId: 'test', loginHint: 'a@example.com' });
  return { auth, ...fake };
}

test('google auth: sem token, precisa renovar; com token novo, só perto de vencer', async () => {
  const { auth, requests } = authWithFakeGoogle();
  assert.equal(auth.expiresWithin(5 * 60 * 1000), true);
  assert.equal(await auth.renew(), 't1');
  assert.equal(requests[0].prompt, '');
  assert.equal(requests[0].include_granted_scopes, true);
  assert.equal(auth.expiresWithin(5 * 60 * 1000), false);
  assert.equal(auth.expiresWithin(60 * 60 * 1000), true);
  assert.equal(auth.isRequesting(), false);
  delete globalThis.google;
});

test('google auth: pedido de permissão no mesmo clique da renovação aproveita a janela e completa depois', async () => {
  const { auth, requests } = authWithFakeGoogle();
  const renewal = auth.renew();
  const scoped = auth.requestScopes([APPDATA_SCOPE]);
  assert.equal(await renewal, 't1');
  assert.equal(await scoped, 't2');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].scope, `${DRIVE_SCOPE} ${APPDATA_SCOPE}`);
  assert.equal(auth.hasScope(APPDATA_SCOPE), true);
  // Com a permissão já no token, a próxima renovação não pede de novo.
  assert.equal(await Promise.all([auth.renew(), auth.requestScopes([APPDATA_SCOPE])]).then((tokens) => tokens.join()), 't3,t3');
  delete globalThis.google;
});
