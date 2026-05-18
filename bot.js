// ============================================================
//  CryptoBot WA — Bot WhatsApp Otomatis Jual Crypto
//  Stack: Node.js + Express + Twilio + CoinGecko API
// ============================================================

const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const twilio = require('twilio');

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));

// ─── KONFIGURASI ────────────────────────────────────────────
const CONFIG = {
  // Twilio (isi dari dashboard twilio.com)
  TWILIO_ACCOUNT_SID: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  TWILIO_AUTH_TOKEN:  'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  TWILIO_WA_NUMBER:   'whatsapp:+14155238886', // nomor sandbox Twilio

  // Bisnis
  MARKUP_PERSEN:  2.5,          // markup harga jual (%)
  MIN_ORDER_IDR:  100_000,      // minimal order (Rp)
  MAX_ORDER_IDR:  50_000_000,   // maksimal order (Rp)

  // Rekening pembayaran
  REKENING: {
    bank: 'BCA',
    nomor: '1234567890',
    atas_nama: 'Toko Crypto Anda',
  },

  // Coin yang dijual (id dari CoinGecko)
  COINS: ['bitcoin','ethereum','binancecoin','solana','ripple','dogecoin'],
};
// ────────────────────────────────────────────────────────────

const client = twilio(CONFIG.TWILIO_ACCOUNT_SID, CONFIG.TWILIO_AUTH_TOKEN);

// State sesi user (in-memory; pakai Redis/DB untuk produksi)
const sessions = {};

// ─── FUNGSI HARGA ────────────────────────────────────────────
let priceCache = {};
let lastFetch = 0;

async function fetchPrices() {
  const now = Date.now();
  if (now - lastFetch < 60_000 && Object.keys(priceCache).length) return priceCache; // cache 1 menit

  const ids = CONFIG.COINS.join(',');
  const res = await axios.get(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=idr&include_24hr_change=true`
  );
  priceCache = res.data;
  lastFetch = now;
  return priceCache;
}

function sellPrice(marketPrice) {
  return Math.round(marketPrice * (1 + CONFIG.MARKUP_PERSEN / 100));
}

function fmtIdr(n) {
  return 'Rp ' + n.toLocaleString('id-ID');
}

const COIN_META = {
  bitcoin:      { symbol: 'BTC', label: 'Bitcoin',  emoji: '₿' },
  ethereum:     { symbol: 'ETH', label: 'Ethereum', emoji: '⬡' },
  binancecoin:  { symbol: 'BNB', label: 'BNB',      emoji: '🟡' },
  solana:       { symbol: 'SOL', label: 'Solana',   emoji: '◎' },
  ripple:       { symbol: 'XRP', label: 'XRP',      emoji: '💧' },
  dogecoin:     { symbol: 'DOGE',label: 'Dogecoin', emoji: '🐶' },
};

// ─── PESAN ───────────────────────────────────────────────────
async function buildMenuMsg() {
  const prices = await fetchPrices();
  let msg = `━━━━━━━━━━━━━━━\n📊 *HARGA CRYPTO KAMI*\n━━━━━━━━━━━━━━━\n\n`;

  CONFIG.COINS.forEach((id, i) => {
    const meta  = COIN_META[id];
    const data  = prices[id];
    if (!data) return;
    const sp    = sellPrice(data.idr);
    const chg   = data.idr_24h_change?.toFixed(2) ?? '0.00';
    const arrow = parseFloat(chg) >= 0 ? '▲' : '▼';
    msg += `*${i+1}. ${meta.emoji} ${meta.label} (${meta.symbol})*\n`;
    msg += `   Harga Jual: ${fmtIdr(sp)}\n`;
    msg += `   24j: ${arrow} ${Math.abs(chg)}%\n\n`;
  });

  msg += `━━━━━━━━━━━━━━━\n`;
  msg += `Balas nomor coin untuk order.\nContoh: ketik *1* untuk Bitcoin\n\n`;
  msg += `Ketik *CEKSALDO* untuk cek harga terbaru.`;
  return msg;
}

async function buildCoinMsg(id) {
  const prices = await fetchPrices();
  const meta   = COIN_META[id];
  const data   = prices[id];
  const sp     = sellPrice(data.idr);

  return (
    `${meta.emoji} *${meta.label} (${meta.symbol})*\n` +
    `━━━━━━━━━━━━━\n` +
    `💰 Harga Jual : ${fmtIdr(sp)}\n` +
    `📉 Harga Market: ${fmtIdr(data.idr)}\n` +
    `⏱ Update: baru saja\n` +
    `━━━━━━━━━━━━━\n` +
    `Min. Order: ${fmtIdr(CONFIG.MIN_ORDER_IDR)}\n\n` +
    `Masukkan *nominal IDR* yang ingin kamu beli:\n` +
    `Contoh: *500000*`
  );
}

function buildOrderMsg(session) {
  const { coin, amountIdr, prices } = session;
  const meta = COIN_META[coin];
  const sp   = sellPrice(prices[coin].idr);
  const qty  = amountIdr / sp;

  return (
    `✅ *KONFIRMASI ORDER*\n` +
    `━━━━━━━━━━━━━\n` +
    `Coin   : ${meta.emoji} ${meta.label}\n` +
    `Jumlah : ${qty.toFixed(8)} ${meta.symbol}\n` +
    `Total  : ${fmtIdr(amountIdr)}\n` +
    `━━━━━━━━━━━━━\n` +
    `💳 *Transfer ke:*\n` +
    `Bank   : ${CONFIG.REKENING.bank}\n` +
    `No Rek : ${CONFIG.REKENING.nomor}\n` +
    `A/N    : ${CONFIG.REKENING.atas_nama}\n` +
    `Nominal: ${fmtIdr(amountIdr)}\n` +
    `━━━━━━━━━━━━━\n` +
    `Setelah transfer, balas *BAYAR* dan kirim bukti transfer.\n` +
    `Atau ketik *BATAL* untuk membatalkan.`
  );
}

// ─── WEBHOOK ─────────────────────────────────────────────────
app.post('/webhook', async (req, res) => {
  const from = req.body.From;  // e.g. "whatsapp:+628123456789"
  const body = (req.body.Body || '').trim().toUpperCase();

  if (!sessions[from]) sessions[from] = { step: 'idle' };
  const session = sessions[from];

  let reply = '';

  try {
    // ── MENU / SAMBUTAN ──
    if (body === 'MENU' || body === 'HALO' || body === 'HI' || body === 'START') {
      sessions[from] = { step: 'menu' };
      reply = `👋 Halo! Selamat datang di *Toko Crypto Kami* 🚀\n\n` + await buildMenuMsg();
    }

    // ── CEK HARGA TERBARU ──
    else if (body === 'CEKSALDO' || body === 'CEK' || body === 'HARGA') {
      reply = await buildMenuMsg();
    }

    // ── PILIH COIN (angka 1–6) ──
    else if (/^[1-6]$/.test(body) && ['menu','idle'].includes(session.step)) {
      const idx  = parseInt(body) - 1;
      const coin = CONFIG.COINS[idx];
      const prices = await fetchPrices();
      sessions[from] = { step: 'input_amount', coin, prices };
      reply = await buildCoinMsg(coin);
    }

    // ── INPUT NOMINAL ──
    else if (session.step === 'input_amount') {
      const amount = parseInt(body.replace(/\D/g, ''));
      if (isNaN(amount)) {
        reply = `⚠️ Format salah. Masukkan nominal angka saja.\nContoh: *500000*`;
      } else if (amount < CONFIG.MIN_ORDER_IDR) {
        reply = `⚠️ Minimal order ${fmtIdr(CONFIG.MIN_ORDER_IDR)}`;
      } else if (amount > CONFIG.MAX_ORDER_IDR) {
        reply = `⚠️ Maksimal order ${fmtIdr(CONFIG.MAX_ORDER_IDR)}`;
      } else {
        session.amountIdr = amount;
        session.step = 'confirm';
        reply = buildOrderMsg(session);
      }
    }

    // ── KONFIRMASI BAYAR ──
    else if (body === 'BAYAR' && session.step === 'confirm') {
      session.step = 'waiting_proof';
      reply =
        `📸 Oke! Silakan kirim *foto/screenshot* bukti transfer sekarang.\n\n` +
        `Order akan diproses dalam *5–15 menit* setelah bukti diterima.`;
    }

    // ── TERIMA BUKTI (media) ──
    else if (session.step === 'waiting_proof' && req.body.NumMedia > 0) {
      const orderId = 'ORD-' + Date.now().toString(36).toUpperCase();
      session.step = 'idle';
      reply =
        `✅ *Bukti diterima!*\n\n` +
        `🔖 Order ID: *${orderId}*\n` +
        `⏳ Estimasi proses: 5–15 menit\n\n` +
        `Kami akan kirim notifikasi setelah crypto dikirim ke wallet kamu.\n\n` +
        `Terima kasih! 🙏`;

      // TODO: notifikasi ke admin
      console.log(`[ORDER] ${orderId} dari ${from} — ${fmtIdr(session.amountIdr)}`);
    }

    // ── BATAL ──
    else if (body === 'BATAL') {
      sessions[from] = { step: 'idle' };
      reply = `❌ Order dibatalkan.\n\nKetik *MENU* untuk kembali ke daftar harga.`;
    }

    // ── BANTUAN ──
    else if (body === 'BANTUAN' || body === 'HELP') {
      reply =
        `ℹ️ *BANTUAN*\n` +
        `━━━━━━━━━━━\n` +
        `• Ketik *MENU* — daftar harga\n` +
        `• Ketik *1–6* — pilih coin\n` +
        `• Ketik *BAYAR* — konfirmasi\n` +
        `• Ketik *BATAL* — batalkan order\n` +
        `• Ketik *CEK* — harga terbaru\n\n` +
        `📞 CS Admin: wa.me/6281234567890`;
    }

    // ── DEFAULT ──
    else {
      reply = `Ketik *MENU* untuk melihat daftar harga crypto 📊\natau *BANTUAN* untuk panduan.`;
    }

    // Kirim balasan via Twilio
    await client.messages.create({
      from: CONFIG.TWILIO_WA_NUMBER,
      to:   from,
      body: reply,
    });

  } catch (err) {
    console.error('[BOT ERROR]', err.message);
  }

  res.sendStatus(200);
});

// ─── SERVER ──────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ CryptoBot WA berjalan di port ${PORT}`);
  console.log(`📡 Webhook: POST /webhook`);
});
