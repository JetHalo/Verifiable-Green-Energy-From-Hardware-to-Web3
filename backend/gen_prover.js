// 从数据库取两条真实签名(total=FROM、total=TO),算出哈希,生成 Noir 的 Prover.toml
const { Pool } = require('pg');
const crypto = require('crypto');
const fs = require('fs');

// 与 server.js 用同一套连接配置(优先 DATABASE_URL,否则用本地 PG* 环境变量)
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false })
  : new Pool({
      host:     process.env.PGHOST     || 'localhost',
      port:     process.env.PGPORT     || 5432,
      user:     process.env.PGUSER,                    // 不填则用系统当前用户
      password: process.env.PGPASSWORD || '',
      database: process.env.PGDATABASE || 'solar_zk',
    });

const PUB_X = Buffer.from('7EDDCE3BAEA0FA164A0FE16217B4B283AA9F0FBDCBF55A420321C61C039867E1', 'hex');
const PUB_Y = Buffer.from('58D6711DE0CF12FC895253080FF3391616948251FBDDE94BFD81CA01119F2E69', 'hex');
const DEVICE_NUM = 1216n;
const FROM = parseInt(process.env.PROVE_FROM ?? '0', 10);
const TO   = parseInt(process.env.PROVE_TO   ?? '3', 10);

// 签名消息 = deviceNum(8字节BE) + total(4字节BE),和 ESP32/server 一致
function msgBytes(total) {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(DEVICE_NUM, 0);
  b.writeUInt32BE(total >>> 0, 8);
  return b;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const arr = (buf) => '[' + [...buf].join(', ') + ']';

// secp256r1 阶 n;把签名规范化成 low-s(ZK 的 ECDSA 通常要求)
const N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551n;
function lowS(sigBuf) {
  const r = sigBuf.subarray(0, 32);
  let s = BigInt('0x' + sigBuf.subarray(32, 64).toString('hex'));
  let changed = false;
  if (s > N / 2n) { s = N - s; changed = true; }
  const sb = Buffer.from(s.toString(16).padStart(64, '0'), 'hex');
  if (changed) console.log('  (规范化了 high-s -> low-s)');
  return Buffer.concat([r, sb]);
}

(async () => {
  const sf = (await pool.query("SELECT signature FROM readings WHERE total_kwh=$1 AND signature<>'' LIMIT 1", [FROM])).rows[0];
  const st = (await pool.query("SELECT signature FROM readings WHERE total_kwh=$1 AND signature<>'' LIMIT 1", [TO])).rows[0];
  if (!sf || !st) { console.error('找不到 total=' + FROM + ' 或 ' + TO + ' 的签名'); process.exit(1); }

  const sigFrom = lowS(Buffer.from(sf.signature, 'hex'));
  const sigTo   = lowS(Buffer.from(st.signature, 'hex'));
  const hashFrom = sha256(msgBytes(FROM));
  const hashTo   = sha256(msgBytes(TO));

  const toml =
`# 自动生成:证明设备签了 total=${FROM} 和 total=${TO} 两条读数
pub_key_x = ${arr(PUB_X)}
pub_key_y = ${arr(PUB_Y)}
hash_from = ${arr(hashFrom)}
hash_to = ${arr(hashTo)}
sig_from = ${arr(sigFrom)}
sig_to = ${arr(sigTo)}
`;
  const out = require('path').join(__dirname, '..', 'noir', 'Prover.toml');
  fs.writeFileSync(out, toml);
  console.log(toml);
  console.log('✅ 已写入', out);
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
