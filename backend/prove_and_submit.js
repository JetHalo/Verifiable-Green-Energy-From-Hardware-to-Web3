// 真实流水线:DB取签名 → 生成证明(nargo/bb) → 转格式 → Kurier 注册vk+提交(domain 2)+轮询到 Aggregated
// 既可被 server 调用(proveAndAggregate),也可命令行单跑(node prove_and_submit.js [from] [to])
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const envText = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
const env = {};
envText.split('\n').forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2]; });
const BASE = (env.KURIER_API_BASE_URL || '').replace(/\/$/, '');
const KEY = env.KURIER_API_KEY;
const CHAIN_ID = parseInt(env.CHAIN_ID || '84532', 10);
const DOMAIN_ID = env.ZKVERIFY_AGGREGATION_DOMAIN_ID ? parseInt(env.ZKVERIFY_AGGREGATION_DOMAIN_ID, 10) : undefined;

const NOIR = path.join(__dirname, '..', 'noir');
const TARGET = path.join(NOIR, 'target');

// from/to:要证明的度数区间。onStep(step):进度回调。返回聚合 tuple。
async function proveAndAggregate({ from, to, onStep = () => {} }) {
  if (!KEY) throw new Error('.env 里没有 KURIER_API_KEY');
  const run = (cmd, cwd, extraEnv) =>
    execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv } });

  // 1) 生成输入 + 证明
  onStep('proving');
  run('node gen_prover.js', __dirname, { PROVE_FROM: String(from), PROVE_TO: String(to) });
  run('nargo execute', NOIR);
  run('bb prove --scheme ultra_honk -b target/green_energy_proof.json -w target/green_energy_proof.gz -o target --oracle_hash keccak', NOIR);
  run('bb write_vk --scheme ultra_honk -b target/green_energy_proof.json -o target --oracle_hash keccak', NOIR);

  // 2) 转格式
  const hex = (buf) => '0x' + Buffer.from(buf).toString('hex');
  const proof = hex(fs.readFileSync(path.join(TARGET, 'proof')));
  const vk = hex(fs.readFileSync(path.join(TARGET, 'vk')));
  const piBuf = fs.readFileSync(path.join(TARGET, 'public_inputs'));
  const publicSignals = [];
  for (let i = 0; i < piBuf.length; i += 32) publicSignals.push('0x' + piBuf.subarray(i, i + 32).toString('hex'));

  // 3) register-vk
  onStep('submitting');
  let res = await fetch(`${BASE}/register-vk/${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proofType: 'ultrahonk', proofOptions: { version: 'V0_84', variant: 'Plain' }, vk })
  });
  let j = await res.json();
  const vkHash = j.vkHash || j.meta?.vkHash || j.hash;

  // 4) submit-proof(带 domainId=2)
  res = await fetch(`${BASE}/submit-proof/${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      proofType: 'ultrahonk',
      vkRegistered: !!vkHash,
      chainId: CHAIN_ID,
      ...(DOMAIN_ID !== undefined ? { domainId: DOMAIN_ID } : {}),
      proofOptions: { version: 'V0_84', variant: 'Plain' },
      proofData: { proof, publicSignals, vk: vkHash || vk }
    })
  });
  j = await res.json();
  const jobId = j.jobId || j.optimisticVerify?.jobId;
  if (!jobId) throw new Error('提交失败,没拿到 jobId: ' + JSON.stringify(j));

  // 5) 轮询到 Aggregated(此时聚合根已在 Base 上,可被 verifyProofAggregation 验证)
  onStep('aggregating');
  for (let i = 0; i < 40; i++) {
    await new Promise(s => setTimeout(s, 15000));
    res = await fetch(`${BASE}/job-status/${KEY}/${jobId}`);
    j = await res.json();
    if (j.status === 'Aggregated' || j.status === 'AggregationPublished') {
      const d = j.aggregationDetails;
      return {
        jobId,
        aggregationId: j.aggregationId,
        domainId: DOMAIN_ID,
        leaf: d.leaf,
        merklePath: d.merkleProof,
        leafCount: d.numberOfLeaves,
        index: d.leafIndex,
        from, to
      };
    }
    if (j.status === 'Failed' || j.error) throw new Error('聚合失败: ' + JSON.stringify(j));
  }
  throw new Error('超时:没等到 Aggregated,jobId=' + jobId);
}

module.exports = { proveAndAggregate };

// 命令行单跑:node prove_and_submit.js [from] [to]
// 用 @@STEP / @@RESULT 标记,方便 server 子进程解析进度
if (require.main === module) {
  const from = parseInt(process.argv[2] ?? '0', 10);
  const to = parseInt(process.argv[3] ?? '3', 10);
  proveAndAggregate({ from, to, onStep: s => console.log('@@STEP:' + s) })
    .then(t => { console.log('@@RESULT:' + JSON.stringify(t)); })
    .catch(e => { console.log('@@ERROR:' + (e.message || String(e))); process.exit(1); });
}
