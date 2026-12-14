// One-time: sign in with Google and save a Google Ads refresh token to backend/.env.
//
//   node backend/scripts/googleAdsConnect.js
//
// Opens a Google sign-in page in the browser (log in as a user who can see the
// Google Ads account), catches the answer on http://localhost:8765, and writes
// GOOGLE_ADS_REFRESH_TOKEN into backend/.env (a copy of the old file is kept as
// .env.bak-<time>). The token itself is never printed.
//
// Uses GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET (else GOOGLE_CLIENT_ID /
// GOOGLE_CLIENT_SECRET). The OAuth client must be in the Google Cloud project
// where the Google Ads API is enabled. A "Desktop app" client works as is; a
// "Web application" client needs http://localhost:8765/oauth2callback added
// as an authorised redirect URI.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ENV_PATH = path.join(__dirname, '..', '.env');
require('dotenv').config({ path: ENV_PATH });
const { OAuth2Client } = require('google-auth-library');

const PORT = Number(process.env.GOOGLE_ADS_CONNECT_PORT) || 8765;
const REDIRECT = `http://localhost:${PORT}/oauth2callback`;
const SCOPE = 'https://www.googleapis.com/auth/adwords';

/** Set KEY=value in .env text: replace the existing line, else append. Pure. */
function setEnvLine(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(text)) return text.replace(re, () => line);
  return `${text.replace(/\n*$/, '')}\n${line}\n`;
}

async function main() {
  const clientId = (process.env.GOOGLE_ADS_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_ADS_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    console.error('Set GOOGLE_ADS_CLIENT_ID and GOOGLE_ADS_CLIENT_SECRET in backend/.env first.');
    process.exit(1);
  }

  const client = new OAuth2Client(clientId, clientSecret, REDIRECT);
  const state = crypto.randomBytes(16).toString('hex');
  const url = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: [SCOPE], state });

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== '/oauth2callback') {
        res.writeHead(404).end();
        return;
      }
      const finish = (msg, ok) => {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain' }).end(msg);
        server.close();
      };
      if (u.searchParams.get('state') !== state) {
        finish('State mismatch — run the script again.', false);
        return reject(new Error('state mismatch'));
      }
      if (u.searchParams.get('error')) {
        finish(`Google said: ${u.searchParams.get('error')}`, false);
        return reject(new Error(u.searchParams.get('error')));
      }
      finish('Connected. You can close this tab and go back to the terminal.', true);
      resolve(u.searchParams.get('code'));
    });
    server.on('error', reject);
    server.listen(PORT, '127.0.0.1', () => {
      console.log('\nOpen this link and sign in with the Google account that has the Google Ads access:\n');
      console.log(url, '\n');
      execFile('xdg-open', [url], () => {});
    });
  });

  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    console.error(
      'Google did not return a refresh token. Remove the app at https://myaccount.google.com/permissions and run again.'
    );
    process.exit(1);
  }

  // Check it works before saving: which Google Ads accounts can this login see?
  client.setCredentials(tokens);
  const version = (process.env.GOOGLE_ADS_API_VERSION || 'v26').trim();
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  if (process.env.GOOGLE_ADS_DEVELOPER_TOKEN) headers['developer-token'] = process.env.GOOGLE_ADS_DEVELOPER_TOKEN.trim();
  try {
    const res = await fetch(`https://googleads.googleapis.com/${version}/customers:listAccessibleCustomers`, { headers });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      const ids = (body.resourceNames || []).map((r) => r.split('/')[1]);
      console.log(`Google Ads accounts this login can see: ${ids.join(', ') || '(none)'}`);
    } else {
      console.warn(`Saved anyway, but the test call failed: ${(body.error && body.error.message) || res.status}`);
    }
  } catch (err) {
    console.warn(`Saved anyway, but the test call failed: ${err.message}`);
  }

  const before = fs.readFileSync(ENV_PATH, 'utf8');
  const backup = `${ENV_PATH}.bak-${Date.now()}`;
  fs.writeFileSync(backup, before, { mode: 0o600 });
  fs.writeFileSync(ENV_PATH, setEnvLine(before, 'GOOGLE_ADS_REFRESH_TOKEN', tokens.refresh_token));
  console.log(`GOOGLE_ADS_REFRESH_TOKEN saved to ${ENV_PATH} (previous file kept at ${path.basename(backup)}).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Google Ads connect failed:', err.message);
    process.exit(1);
  });
}

module.exports = { setEnvLine };
