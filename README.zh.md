# 可验证绿电 —— 从硬件到 Web3

[English](README.md) · **中文**

一个完整的 demo:把**逆变器里真实的太阳能发电数据**采集出来,在源头用硬件**安全元件(ATECC608)**
签名,再用 **Noir** 零知识电路证明发电量,通过 **zkVerify** 验证(聚合后结算到 **Base Sepolia**),
最后**铸造成一个 NFT**,并能在一个小型市场上交易。

> 信任边界被收窄到一颗芯片:数据在被读出的那一刻就签了名,所以等它到链上时,不可能被人偷偷造假。

---

## 整体流程一览

```
太阳能板 → 逆变器(SP-1216)→ MAX485(RS485→TTL)→ ESP32
   → ATECC608 签名(ECDSA P-256)→ POST /upload → 后端 → Postgres
   → Noir 证明 → Kurier(register-vk + submit-proof,domainId 2)→ zkVerify
   → 聚合 root 上 Base Sepolia → 合约 verifyProofAggregation() → 铸 NFT
   → 在市场上挂单 / 购买
```

## 文件夹结构

```
green-energy/
├── contracts/      Solidity(Foundry):GreenEnergyCredit(ERC-1155)+ Marketplace + 部署脚本
├── backend/        Node/Express 服务器 + 真实证明流水线(gen_prover + prove_and_submit)
├── frontend/       index.html(Dashboard)+ market.html(Marketplace)—— 由后端托管
├── noir/           Noir 电路(src/main.nr)—— 验证 P-256 签名,输出 1 个 Poseidon 承诺
├── firmware/       solar_modbus_signed_en.ino —— 真实的 Modbus 采集 + ATECC608 签名(Arduino)
├── knowledgebase/  结构化文档(YAML),讲 zkVerify / Kurier / 证明 —— 喂给 AI 来帮你建应用
├── device_pubkey.md  设备公钥(P-256)—— 服务器 / 电路 / 合约 验签时用
└── README.md
```

## 已部署地址(Base Sepolia,chainId 84532)

| 是什么 | 地址 |
|---|---|
| GreenEnergyCredit(ERC-1155) | `0xa1299F4ADceF1da0Ff0c468633c1E1CcAdb7Acca` |
| GreenEnergyMarketplace | `0xcBBa5A0e152ED5bACa73e566bBAcBd930dd56f6d` |
| zkVerify 聚合验证器 | `0x0807C544D38aE7729f8798388d89Be6502A1e8A8` |
| 聚合 domainId | `2` |

---

## ⚠️ 密钥 —— 先看这里

本仓库**不含**任何密钥,也**不含**任何造假数据。运行前,请用模板自己创建 `.env`:

- `backend/.env`  ← 复制自 `backend/.env.example`(你自己的 **Kurier API key**、数据库、RPC)
- `contracts/.env` ← 复制自 `contracts/.env.example`(你自己的**部署私钥**)

**Kurier API key 只放在后端** —— 前端永远不直连 Kurier。**ATECC608 的私钥永远在芯片里**。
绝不要把真实的 `.env` 提交上去。

---

## 环境依赖

- **Node.js** 18+
- **PostgreSQL** 14+
- **Foundry**(`forge`、`cast`)—— 用于合约
- **Noir** `nargo` 1.0.0-beta.6 + **Barretenberg** `bb` v0.84.0 —— 用于生成证明
- **Arduino IDE**,装 **ESP32** 开发板包和 **SparkFun ATECCX08a** 库 —— 用于固件

---

## 硬件 —— 采购清单(BOM)

复现硬件这一头需要买的东西(不含价格)。

| # | 物品 | 备注 |
|---|---|---|
| 1 | 离网逆控一体机(1.6 kW / 12 V) | 下单**必选「RS485 通信」选配** |
| 2 | 太阳能板 —— **隆基 LR8-48HGD-440M,440 W × 2** | 两块**串联**(≥ 60–76 V),逆变器 MPPT 才能启动 |
| 3 | **磷酸铁锂电池,12 V** | 必须 12 V,和 SP-1216 匹配 |
| 4 | 光伏线 + MC4 接头 + 保险丝 | 连接 板 ↔ 逆变器 ↔ 电池 |
| 5 | **ESP32** 开发板(CH340,Type-C) | 自带 WiFi,无需另购模块 |
| 6 | TTL ↔ RS485 模块(**MAX485**) | 选**自动流向**款(接线和代码更简单) |
| 7 | **ATECC608** 签名芯片模块 | 下单备注请卖家**帮焊排针** |
| 8 | 母对母杜邦线 | 连 ESP32 / MAX485 / ATECC608 |
| 9 | 面包板 | 免焊,连接更稳 |
| 10 | USB-C 数据线 | 烧录固件用 |
| 11 | 云服务器 / 任意主机(可选) | 跑后端;也可以在本地跑 |

**接线提示:** 电池主回路电流可达约 **120 A**,所以主回路用 **25 mm²** 线,线头压**铜鼻子**。

**不需要买:** WiFi 模块(ESP32 自带)、单独的电表(逆变器自带计量,RS485 直接读)。

---

## 1. 后端 —— 怎么启动

后端把所有东西都存在 **PostgreSQL**(数据库 `solar_zk`):ESP32 每条签名读数进 `readings` 表,
每次铸造进 `nft_mints` 表。证明流水线(`gen_prover.js`)会再从这个数据库里把两条签名读出来,
拼成电路输入。所以 Postgres 是必需的。

```bash
cd backend
cp .env.example .env          # 然后填 KURIER_API_KEY、数据库、等等
npm install

# 数据库(只需一次):
createdb solar_zk
# 表会在启动时自动创建,你也可以手动建:
psql solar_zk -f schema.sql

node server.js                # -> http://localhost:3000
```

**数据库配置**来自 `backend/.env`:可以设 `DATABASE_URL`,或用
`PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` 这几项。本地把 `PGUSER` 留空,
就会用你的系统用户(trust 认证)。表结构见 [`backend/schema.sql`](backend/schema.sql)。

启动后,服务器自动建好 `readings`、`nft_mints` 两张表,并从 `../frontend` 托管前端。打开:

- Dashboard:    `http://localhost:3000/`
- Marketplace:  `http://localhost:3000/market.html`

常用接口:`GET /readings`、`GET /nfts`、`GET /last-total`、`POST /upload`、
`POST /mint/start`、`GET /mint/status`。

---

## 2. 合约 —— 部署

```bash
cd contracts
cp .env.example .env          # 填 PRIVATE_KEY(部署钱包要有 Base Sepolia 测试 ETH)
forge install                 # 拉取 OpenZeppelin / forge-std
forge build

# 部署到 Base Sepolia
forge script script/Deploy.s.sol \
  --rpc-url "$BASE_SEPOLIA_RPC_URL" \
  --broadcast
```

- **GreenEnergyCredit** 是一个 ERC-1155 额度。它的 `mint()` 会调用 zkVerify 验证器上的
  `verifyProofAggregation(...)` —— 只有证明确实在 `domainId 2` 下被聚合过,才会铸造。它还会防重放
  (`usedAgg`),并维护每台设备的累计游标(`lastTo`)。
- **GreenEnergyMarketplace** 是一个简单的托管市场:`list` / `buy`(支持部分购买)/ `cancel`,用 ETH 结算。

如果你重新部署了,记得更新 `frontend/index.html`、`frontend/market.html` 以及
`backend/server.js`(`CREDIT`)里的地址。

---

## 3. Arduino(ESP32)—— 它怎么写数据

固件是 `firmware/solar_modbus_signed_en.ino`。**这是真实的采集固件** —— 没有任何写死的数据,
度数直接来自逆变器的**总发电量寄存器 `0x310D`**,通过 Modbus 读出。

每个循环(每小时一次)做的事:
1. 发一帧 Modbus 请求(设备 `0x01`、功能码 `0x04`、CRC16-MODBUS),从 `0x3100` 起读 18 个寄存器 ——
   PV 电压/电流/功率、当日 kWh、累计 kWh。
2. 拼出消息 `SHA256( device_num(8 字节大端) + total_kWh(4 字节大端) )`。
   *(这个布局,后端验签和 Noir 电路用的是完全一样的。)*
3. **ATECC608** 用它的 P-256 私钥对这个哈希签名(私钥永远不出芯片)。
4. 把读数 + 签名 `POST` 到 `/upload`。

**接线**
- 逆变器 RS485 → MAX485 模块;MAX485 `RO → ESP32 GPIO18`、`DI → GPIO17`。
- ATECC608 走 I²C:`SDA → GPIO8`、`SCL → GPIO9`、`VCC → 3V3`、`GND → GND`(地址 `0x60`)。

**烧录前,改一下 `.ino` 顶部:**
- `WIFI_SSID` / `WIFI_PASS` —— 你的 2.4G WiFi。
- `SERVER_URL` —— 你跑后端那台机器的局域网 IP,例如 `http://192.168.x.x:3000/upload`。

**烧录**(Arduino IDE):
- `Tools → Board` → 选你的 ESP32 型号。
- `Tools → Port` → 选 ESP32 的串口。
- `Tools → USB CDC On Boot → Enabled`(否则串口监视器没输出)。
- 编译 + 上传,然后打开串口监视器(115200),应看到
  `POST -> HTTP 200  total=… signature=OK`。Dashboard 会实时更新。

> 注意:芯片是一次性锁死的。如果出现 `signature=(empty)`,说明 ATECC608 没接好/没锁,这条读数后面
> 就没法被证明。请检查 I²C 接线。

---

## 4. NFT —— 铸造流程(Dashboard → zkVerify → Base)

在 Dashboard 上点 **Mint**。背后发生:

1. 前端调 `POST /mint/start`。后端算出要铸的区间:`from = 链上 lastTo`,`to = 数据库里最新的累计 kWh`。
2. 后端起子进程跑 `prove_and_submit.js`,它会:
   - 跑 `gen_prover.js` → 从 Postgres 取**两条真实签名读数**(`total = from` 和 `total = to`),
     写出 `noir/Prover.toml`;
   - 跑 `nargo execute`,再 `bb prove` 和 `bb write_vk`(UltraHonk,`--oracle_hash keccak`);
   - 提交给 **Kurier**(见第 5 节),轮询到 `Aggregated`,拿回
     `aggregationId / leaf / merklePath / leafCount / index`。
3. 前端轮询 `GET /mint/status`。聚合好后,MetaMask 弹出,用户调用
   `GreenEnergyCredit.mint(...)`,它内部调用 `0x0807…1e8A8` 上的
   `verifyProofAggregation(...)`。验过才铸 NFT。
4. `POST /mint/record` 把真实交易哈希存进库;它会出现在 Dashboard 的 Mint History 里,带 Base 浏览器链接。

电路(`noir/src/main.nr`)在电路**内部**验两条 P-256 签名(`std::ecdsa_secp256r1`,和 ATECC608
用的是同一套算法),并把公钥 + 哈希折成一个 **Poseidon2** 承诺,这样只有 1 个公开输入(≤ 32 的上限)。

---

## 5. Kurier —— 验证是怎么提交的

我们用 **Kurier**(zkVerify 的 REST 中继),所以后端**不需要 Substrate 钱包** —— 只要一个 API key。
`prove_and_submit.js` 做这三步:

1. `POST {KURIER_API_BASE_URL}/register-vk/{API_KEY}`,带 `proofType: ultrahonk`、
   `proofOptions: { version: V0_84, variant: Plain }` 和 `vk` → 返回 `vkHash`。
2. `POST {KURIER_API_BASE_URL}/submit-proof/{API_KEY}`,带 `domainId: 2` 和
   `proofData { proof, publicSignals, vk: vkHash }` → 返回一个 `jobId`。
3. 每 15 秒轮询 `GET {KURIER_API_BASE_URL}/job-status/{API_KEY}/{jobId}`,直到
   `status === 'Aggregated'`,再读 `aggregationDetails`
   (`leaf`、`merkleProof`、`numberOfLeaves`、`leafIndex`)。

这几个值正好就是合约 `verifyProofAggregation` 需要的参数。

> **Kurier API key 只放在 `backend/.env` 里。** 前端永远走你自己的后端,绝不直连 Kurier。

---

## 6. 市场 —— 怎么用这个 NFT

打开 `market.html`,连接钱包(Base Sepolia):
- **挂单(List)**:选一个 tokenId 和数量,设一个 ETH 价格,挂出去卖。
- **购买(Buy)**:另一个钱包买下整单或部分;NFT 转移、ETH 结算。
- **取消(Cancel)**:卖家可以撤单。

每一份绿电额度(ERC-1155)对应一段已验证的清洁发电;买家之后可以**注销(retire)**它来抵消碳排放。

---

## 7. 知识库 —— 怎么用

`knowledgebase/` 文件夹是一组结构化的 **YAML 文档**,讲清楚 zkVerify、Kurier、证明聚合、合约验证、
env 布局、版本锁定、安全边界这些到底是怎么工作的。它们是专门写来**喂给 AI 编程助手**的
(Claude、Cursor 等),让它帮你把前端 / 集成写出来,而不用你一份份手读。

从这几个入口开始:
- `knowledgebase/INDEX.yaml` —— 每篇文档的索引和它讲什么。
- `knowledgebase/README.md` —— 知识库是怎么组织的。
- `knowledgebase/handbook/` —— 可直接抄的完整示例(Kurier 聚合、直连、非聚合)。

**怎么配合 AI 助手用:**
1. 把整个 `knowledgebase/` 文件夹丢给助手(拖进去,或加进工作区/上下文)。
2. 用大白话提需求,例如:*"用这个知识库,帮我做一个 Dashboard,从后端读我的 readings,加一个 Mint
   按钮,用 Kurier 集成 zkVerify、domainId 用 2。"*
3. 助手会去读 `kurier.api.yaml`、`proof.aggregation.yaml`、`base.contract.verification.yaml`、
   `env.schema.yaml` 等,生成的代码就已经符合本项目的约定。

值得了解的关键文件:
- `kurier.api.yaml`、`kurier.status.yaml` —— Kurier REST 流程(register-vk → submit-proof → 轮询)。
- `proof.aggregation.yaml`、`proof.statement.yaml` —— 证明怎么聚合、我们到底证明什么。
- `base.contract.verification.yaml` —— Base 上 `verifyProofAggregation` 的参数。
- `version.alignment.yaml` —— 必须对齐的 `nargo` / `bb` / proof 选项版本。
- `security.boundaries.yaml` —— 哪些必须留在服务端(比如 Kurier API key)。

---

## 最终成果 —— 在线 demo

市场前端是用 **Remix QuickDapp** 生成、部署到 **IPFS + ENS** 的。这是最终、公开可访问的成果:

### 👉 https://marketplacetest.remixdapp.eth.limo/

用一个 Base Sepolia 钱包连接,就能看挂单、挂出绿电 NFT、买入。
