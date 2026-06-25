// ===== 太阳能 IoT × ZK demo —— 服务器(Postgres 版) =====
// 流程:ESP32 发数据 → 存 readings → 累计每满 1 度 → 建一条 nft_mints
//       → (待补)验签 → 生成 ZK 证明 → zkVerify 验证 → Base 铸 1 个 NFT
// 跑法:npm install  然后  node server.js

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'frontend')));   // 前端在 ../frontend(index.html=Dashboard, market.html=Marketplace)

// 云上(Railway 等)会给一个 DATABASE_URL;本地没有就用下面的本地配置
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
    })
  : new Pool({
      host:     process.env.PGHOST     || 'localhost',
      port:     process.env.PGPORT     || 5432,
      user:     process.env.PGUSER,                    // 不填则用系统当前用户(本地 trust 认证)
      password: process.env.PGPASSWORD || '',
      database: process.env.PGDATABASE || 'solar_zk',
    });

// —— 设备公钥(ATECC608,P-256)+ 验签 —— 来自 device_pubkey.md
const PUB_X = Buffer.from('7EDDCE3BAEA0FA164A0FE16217B4B283AA9F0FBDCBF55A420321C61C039867E1', 'hex');
const PUB_Y = Buffer.from('58D6711DE0CF12FC895253080FF3391616948251FBDDE94BFD81CA01119F2E69', 'hex');
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let deviceKey = null;
try {
  deviceKey = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64url(PUB_X), y: b64url(PUB_Y) },
    format: 'jwk',
  });
} catch (e) { console.error('公钥构建失败:', e.message); }

// 验签:消息 = deviceNum(8字节大端) + totalKWh(4字节大端),SHA256,P-256 ECDSA(原始 r‖s)
// 和 ESP32、Noir 电路算法一致。返回 true/false;没签名或没公钥返回 null。
function verifySig(deviceNum, totalKWh, sigHex) {
  if (!sigHex || !deviceKey) return null;
  try {
    const msg = Buffer.alloc(12);
    msg.writeBigUInt64BE(BigInt(deviceNum || 0), 0);
    msg.writeUInt32BE((totalKWh >>> 0), 8);
    const sig = Buffer.from(sigHex, 'hex');
    return crypto.verify('sha256', msg, { key: deviceKey, dsaEncoding: 'ieee-p1363' }, sig);
  } catch (e) { return false; }
}

// —— 建两张表 ——
async function initDb() {
  // 1) 测量数据日志:每次上传一条(字段对应逆变器寄存器)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS readings (
      id          SERIAL PRIMARY KEY,
      time        TIMESTAMPTZ DEFAULT now(),
      device_id   TEXT,
      pv_voltage  REAL,      -- 光伏电压 V    (寄存器 0x3103 ×0.1)
      pv_current  REAL,      -- 光伏电流 A    (0x3104 ×0.1)
      pv_power    INTEGER,   -- 光伏功率 W    (0x3105)
      day_kwh     REAL,      -- 日发电量 度   (0x310C ×0.1)
      total_kwh   REAL,      -- 累计发电量 度 (0x310D)  ← NFT 按这个算
      signature   TEXT,      -- ATECC608 签名
      raw         JSONB      -- 完整原始数据(其余寄存器都进这里,不丢)
    )
  `);

  // 给老表补上 verified 列(验签结果)
  await pool.query(`ALTER TABLE readings ADD COLUMN IF NOT EXISTS verified BOOLEAN`);

  // 2) 每点一次"铸造" = 一批:从上次铸到的度 → 这次的累计总度
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nft_mints (
      id               SERIAL PRIMARY KEY,
      device_id        TEXT,
      from_kwh         INTEGER,                 -- 从第几度(上次铸到这)
      to_kwh           INTEGER,                 -- 到第几度(这次的累计总量)
      amount           INTEGER,                 -- 这次铸了多少度 = to - from
      proof            JSONB,                   -- ZK 证明
      zkverify_status  TEXT DEFAULT 'pending',
      zkverify_receipt TEXT,
      base_tx_hash     TEXT,                    -- Base 交易哈希
      nft_token_id     TEXT,
      status           TEXT DEFAULT 'pending',  -- pending / minted
      created_at       TIMESTAMPTZ DEFAULT now()
    )
  `);

  console.log('数据库表 readings / nft_mints 就绪');
}

// —— ESP32 上传数据(只存;铸造交给 Dashboard 的按钮触发)——
// 可选 time 字段:带了就用它当这条读数的时间(比如回放 23 号的某个整点),没带就用 now()。
app.post('/upload', async (req, res) => {
  try {
    const { deviceId, deviceNum, pvVoltage, pvCurrent, pvPower, dayKWh, totalKWh, signature, time } = req.body;
    const verified = verifySig(deviceNum, totalKWh, signature);   // 验签:true/false/null
    console.log('收到:', req.body, '| 验签:', verified);
    if (time) {
      await pool.query(
        `INSERT INTO readings (time, device_id, pv_voltage, pv_current, pv_power, day_kwh, total_kwh, signature, verified, raw)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [time, deviceId, pvVoltage, pvCurrent, pvPower, dayKWh, totalKWh, signature, verified, JSON.stringify(req.body)]
      );
    } else {
      await pool.query(
        `INSERT INTO readings (device_id, pv_voltage, pv_current, pv_power, day_kwh, total_kwh, signature, verified, raw)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [deviceId, pvVoltage, pvCurrent, pvPower, dayKWh, totalKWh, signature, verified, JSON.stringify(req.body)]
      );
    }
    res.json({ ok: true, verified });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// —— 点"铸造"按钮:把(最新总量 − 上次铸到的度)这一批,记成一条 ——
// ===== 真实铸造流水线 =====
// 前端点 Mint:① /mint/start 后端起子进程跑真证明+zkVerify聚合(domain 2);
//   ② 前端轮询 /mint/status;③ aggregated 后,前端用 MetaMask 调合约 mint(真链上交易);
//   ④ /mint/record 把真实 txHash 记进库。
const { spawn, execSync } = require('child_process');

const CREDIT          = '0xa1299F4ADceF1da0Ff0c468633c1E1CcAdb7Acca';
const RPC_URL         = 'https://sepolia.base.org';
const DEVICE_KEY_HASH = '0x8316951fba524a6cf0a95174f856d0c46984c61fdc1b6f1b0a036a2343a1e83a'; // keccak(pubX||pubY)
const DOMAIN_ID       = 2;

// 读链上 lastTo:合约里设备已铸到的累计度数(铸造必须从这接续)
function onchainLastTo() {
  const out = execSync(
    `cast call ${CREDIT} "lastTo(bytes32)(uint256)" ${DEVICE_KEY_HASH} --rpc-url ${RPC_URL}`
  ).toString().trim();
  return parseInt(out, 10) || 0;
}
async function latestTotal(deviceId) {
  const r = await pool.query(
    `SELECT total_kwh FROM readings WHERE device_id=$1 ORDER BY time DESC LIMIT 1`, [deviceId]);
  return r.rows[0] ? Math.floor(r.rows[0].total_kwh || 0) : 0;
}

// 计划:from=链上lastTo,to=最新总量,以及前端铸造要用的参数
app.get('/mint/plan', async (req, res) => {
  try {
    const deviceId = req.query.deviceId || 'SP1216-01';
    const to = await latestTotal(deviceId);
    const from = onchainLastTo();
    res.json({ from, to, amount: Math.max(0, to - from),
      deviceKeyHash: DEVICE_KEY_HASH, credit: CREDIT, domainId: DOMAIN_ID });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 后台任务表:jobId -> { step, from, to, tuple?, error? }
const mintJobs = new Map();

app.post('/mint/start', async (req, res) => {
  try {
    const deviceId = (req.body && req.body.deviceId) || 'SP1216-01';
    const to = await latestTotal(deviceId);
    const from = onchainLastTo();
    if (to <= from) return res.json({ error: '没有新发的电可铸', from, to });

    const jobId = crypto.randomUUID();
    mintJobs.set(jobId, { step: 'proving', from, to });
    res.json({ jobId, from, to });

    // 子进程跑证明+聚合(不阻塞 server),解析 stdout 标记
    const child = spawn('node', ['prove_and_submit.js', String(from), String(to)], { cwd: __dirname });
    let buf = '';
    const handle = (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        const j = mintJobs.get(jobId); if (!j) continue;
        if (line.startsWith('@@STEP:'))   j.step = line.slice(7).trim();
        if (line.startsWith('@@RESULT:')) { j.step = 'aggregated'; j.tuple = JSON.parse(line.slice(9)); }
        if (line.startsWith('@@ERROR:'))  { j.step = 'error'; j.error = line.slice(8).trim(); }
      }
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', d => process.stderr.write(d));   // bb/nargo 噪声直接透传到 server 控制台
    child.on('close', code => {
      const j = mintJobs.get(jobId);
      if (j && j.step !== 'aggregated' && j.step !== 'error') { j.step = 'error'; j.error = '子进程退出 code=' + code; }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/mint/status', (req, res) => {
  const j = mintJobs.get(req.query.jobId);
  if (!j) return res.status(404).json({ error: 'no such job' });
  res.json(j);
});

// 前端 MetaMask 铸完后,把真实交易记进库
app.post('/mint/record', async (req, res) => {
  try {
    const { deviceId = 'SP1216-01', from, to, amount, aggregationId, txHash } = req.body;
    await pool.query(
      `INSERT INTO nft_mints (device_id, from_kwh, to_kwh, amount, status, zkverify_status, zkverify_receipt, base_tx_hash)
       VALUES ($1,$2,$3,$4,'minted','Aggregated',$5,$6)`,
      [deviceId, from, to, to - from, String(aggregationId), txHash]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// —— 查看 ——
app.get('/readings', async (req, res) =>
  res.json((await pool.query('SELECT * FROM readings ORDER BY time DESC LIMIT 100')).rows));
app.get('/nfts', async (req, res) =>
  res.json((await pool.query('SELECT * FROM nft_mints ORDER BY id DESC')).rows));

// ESP32 开机问当前累计总量(整数度),用来接续,不会倒回 0
app.get('/last-total', async (req, res) => {
  const deviceId = req.query.deviceId || 'SP1216-01';
  const r = await pool.query(
    `SELECT total_kwh FROM readings WHERE device_id=$1 ORDER BY time DESC LIMIT 1`, [deviceId]);
  res.json({ total: r.rows[0] ? Math.floor(r.rows[0].total_kwh || 0) : 0 });
});

const PORT = process.env.PORT || 3000;   // 云上会自动给 PORT,本地用 3000
initDb()
  .then(() => app.listen(PORT, () => console.log(`服务器已启动:http://localhost:${PORT}  (查看: /readings  /nfts)`)))
  .catch(e => console.error('数据库连接失败,检查 Postgres / 配置:', e.message));
