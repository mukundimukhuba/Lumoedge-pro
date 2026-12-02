/**
 * Offline proof: Android/native API root resolves to production Vercel
 * (same host as https://lumoedgepro.vercel.app), not empty / 127.0.0.1.
 *
 * Run: node scripts/test-android-api-root.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const apiRootSrc = fs.readFileSync(
  path.join(root, 'mobile/src/apiRoot.ts'),
  'utf8',
);
const brokersSrc = fs.readFileSync(
  path.join(root, 'mobile/src/brokers/api.ts'),
  'utf8',
);
const scanSrc = fs.readFileSync(path.join(root, 'mobile/src/scan/api.ts'), 'utf8');
const licensesSrc = fs.readFileSync(
  path.join(root, 'mobile/src/licenses/remoteApi.ts'),
  'utf8',
);
const subsSrc = fs.readFileSync(
  path.join(root, 'mobile/src/subscriptions/remoteApi.ts'),
  'utf8',
);
const mentorsSrc = fs.readFileSync(
  path.join(root, 'mobile/src/portal/data/mentorsApi.ts'),
  'utf8',
);
const supabaseSrc = fs.readFileSync(
  path.join(root, 'mobile/src/supabase/client.ts'),
  'utf8',
);
const appJson = JSON.parse(
  fs.readFileSync(path.join(root, 'mobile/app.json'), 'utf8'),
);
const easJson = JSON.parse(
  fs.readFileSync(path.join(root, 'mobile/eas.json'), 'utf8'),
);

assert.match(
  apiRootSrc,
  /PRODUCTION_API_ROOT\s*=\s*'https:\/\/lumoedgepro\.vercel\.app'/,
  'PRODUCTION_API_ROOT must point at Vercel production',
);
assert.match(
  apiRootSrc,
  /return PRODUCTION_API_ROOT/,
  'Native path must return PRODUCTION_API_ROOT',
);
assert.match(
  brokersSrc,
  /from '\.\.\/apiRoot'/,
  'brokers/api must use shared apiRoot',
);
assert.match(brokersSrc, /getApiRoot\(\)/, 'brokers getBrokersApiRoot → getApiRoot');
assert.match(scanSrc, /from '\.\.\/apiRoot'/, 'scan/api must use shared apiRoot');
assert.match(scanSrc, /getApiRoot\(\)/, 'getScanApiRoot → getApiRoot');
assert.match(
  licensesSrc,
  /from '\.\.\/apiRoot'/,
  'licenses remoteApi must use getApiRoot',
);
assert.match(subsSrc, /from '\.\.\/apiRoot'/, 'subscriptions must use getApiRoot');
assert.match(
  mentorsSrc,
  /from '\.\.\/\.\.\/apiRoot'/,
  'mentorsApi must use getApiRoot',
);
assert.match(
  supabaseSrc,
  /apiUrl\('\/api\/public-config'\)/,
  'hydrateSupabaseConfig must use absolute apiUrl on native',
);

assert.equal(
  appJson.expo?.android?.package,
  'com.lumoedge.pro',
  'Android package id required for builds',
);
assert.ok(
  (appJson.expo?.android?.permissions || []).includes(
    'android.permission.INTERNET',
  ),
  'INTERNET permission required',
);
assert.ok(easJson.build?.preview?.android?.buildType, 'eas.json preview APK');
assert.ok(
  easJson.build?.production?.android?.buildType,
  'eas.json production AAB',
);

console.log('OK: Android API root + package/eas config parity proofs passed');
