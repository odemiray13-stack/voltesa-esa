import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';

const address = process.argv[2];
let url;
try {
  url = new URL(address);
  if (url.protocol !== 'https:' || url.pathname !== '/telegram/webhook' || url.username || url.password || url.search || url.hash) throw new Error();
} catch {
  console.error('Kullanım: node scripts/set-telegram-webhook.mjs https://BOT-WORKER/telegram/webhook');
  process.exit(1);
}
if (!process.stdin.isTTY) {
  console.error('Bu aracı etkileşimli terminalde çalıştırın.');
  process.exit(1);
}

let silent = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!silent) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
async function hidden(label) {
  process.stdout.write(label);
  silent = true;
  try {
    return (await rl.question('')).trim();
  } finally {
    silent = false;
    process.stdout.write('\n');
  }
}
try {
  const token = await hidden('BotFather tokeni (gizli): ');
  const secret = await hidden('Webhook doğrulama değeri (gizli): ');
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token) || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    throw new Error('Token veya webhook doğrulama değerinin biçimi geçersiz.');
  }
  const response = await fetch('https://api.telegram.org/bot' + token + '/setWebhook', {
    method: 'POST', signal: AbortSignal.timeout(15_000), redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: url.href, secret_token: secret, allowed_updates: ['message'], max_connections: 4 }),
  });
  const data = await response.json();
  if (!response.ok || data.ok !== true) throw new Error('Telegram isteği reddetti. HTTP durumu: ' + response.status);
  console.log('Telegram webhook kaydı tamamlandı.');
} catch (error) {
  console.error(error.name === 'Error' ? error.message : 'Telegram bağlantısı kurulamadı.');
  process.exitCode = 1;
} finally {
  rl.close();
}
