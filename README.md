# Verifiable Green Energy — From Hardware to Web3

**English** · [中文](README.zh.md)

A full demo that takes **real solar-power data from an inverter**, signs it at the
source with a hardware **Secure Element (ATECC608)**, proves the generated amount with a
**Noir** zero-knowledge circuit, gets it verified through **zkVerify** (aggregated and
settled on **Base Sepolia**), and finally **mints an NFT** that can be traded on a small
marketplace.

> The trust boundary is shrunk down to a single chip: the data is signed the moment it is
> read, so by the time it reaches the chain it cannot have been silently faked.

---

## Pipeline at a glance

```
Solar panel → Inverter (SP-1216) → MAX485 (RS485→TTL) → ESP32
   → ATECC608 signs (ECDSA P-256)  → POST /upload → backend → Postgres
   → Noir proof  → Kurier (register-vk + submit-proof, domainId 2) → zkVerify
   → aggregation root on Base Sepolia → contract verifyProofAggregation() → mint NFT
   → list / buy on the Marketplace
```

## Folder layout

```
green-energy/
├── contracts/      Solidity (Foundry): GreenEnergyCredit (ERC-1155) + Marketplace + deploy script
├── backend/        Node/Express server + the real proof pipeline (gen_prover + prove_and_submit)
├── frontend/       index.html (Dashboard) + market.html (Marketplace) — served by the backend
├── noir/           Noir circuit (src/main.nr) — verifies the P-256 signatures, outputs 1 Poseidon commitment
├── firmware/       solar_modbus_signed_en.ino — REAL Modbus acquisition + ATECC608 signing (Arduino)
├── knowledgebase/  structured docs (YAML) about zkVerify / Kurier / proofs — feed these to an AI to build the app
├── device_pubkey.md  the device's public key (P-256) — used by server / circuit / contract to verify
└── README.md
```

## Deployed addresses (Base Sepolia, chainId 84532)

| What | Address |
|---|---|
| GreenEnergyCredit (ERC-1155) | `0xa1299F4ADceF1da0Ff0c468633c1E1CcAdb7Acca` |
| GreenEnergyMarketplace | `0xcBBa5A0e152ED5bACa73e566bBAcBd930dd56f6d` |
| zkVerify aggregation verifier | `0x0807C544D38aE7729f8798388d89Be6502A1e8A8` |
| Aggregation domainId | `2` |

---

## ⚠️ Secrets — read first

This repo contains **no** secrets and **no** fabricated data. Before running, create your
own `.env` files from the provided templates:

- `backend/.env`  ← copy from `backend/.env.example` (your **Kurier API key**, DB, RPC)
- `contracts/.env` ← copy from `contracts/.env.example` (your **deployer private key**)

The **Kurier API key stays on the backend only** — the frontend never talks to Kurier
directly. The **ATECC608 private key never leaves the chip**. Never commit a real `.env`.

---

## Prerequisites

- **Node.js** 18+
- **PostgreSQL** 14+
- **Foundry** (`forge`, `cast`) — for contracts
- **Noir** `nargo` 1.0.0-beta.6 + **Barretenberg** `bb` v0.84.0 — for proving
- **Arduino IDE** with the **ESP32** board package and the **SparkFun ATECCX08a** library — for firmware

---

## Hardware — Bill of Materials (BOM)

What you need to reproduce the physical side (no prices).

| # | Item | Notes |
|---|---|---|
| 1 | Off-grid all-in-one inverter (1.6 kW / 12 V) | **must choose the RS485 option** when ordering |
| 2 | Solar panels — **LONGi LR8-48HGD-440M, 440 W × 2** | wire the two **in series** (≥ 60–76 V) so the inverter's MPPT starts |
| 3 | **LiFePO4 battery, 12 V** | must be 12 V to match the SP-1216 |
| 4 | PV cable + MC4 connectors + fuse | panel ↔ inverter ↔ battery |
| 5 | **ESP32** dev board (CH340, Type-C) | built-in WiFi, no extra module needed |
| 6 | TTL ↔ RS485 module (**MAX485**) | pick the **auto-direction** type (simpler wiring/code) |
| 7 | **ATECC608** signing module | ask the seller to **pre-solder the header pins** |
| 8 | Female-female DuPont / jumper wires | connect ESP32 / MAX485 / ATECC608 |
| 9 | Breadboard | solder-free, keeps connections stable |
| 10 | USB-C cable | for flashing the firmware |
| 11 | Cloud server / any host (optional) | runs the backend; can also run locally |

**Wiring note:** the battery main loop carries up to ~**120 A**, so use **25 mm²** wire with crimped **cable lugs**.

**Not needed:** a WiFi module (the ESP32 has WiFi) or a separate meter (the inverter meters and exposes the data over RS485).

---

## 1. Backend — how to start

The backend stores everything in **PostgreSQL** (database `solar_zk`): every signed reading
from the ESP32 goes into the `readings` table, and every mint into `nft_mints`. The proof
pipeline (`gen_prover.js`) reads the two signed readings back out of this DB to build the
circuit inputs. So Postgres is required.

```bash
cd backend
cp .env.example .env          # then fill in KURIER_API_KEY, DB, etc.
npm install

# database (only once):
createdb solar_zk
# tables are auto-created on boot, but you can also apply them explicitly:
psql solar_zk -f schema.sql

node server.js                # -> http://localhost:3000
```

**Database config** comes from `backend/.env`: either set `DATABASE_URL`, or the
`PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` fields. Locally, leaving
`PGUSER` empty uses your system user (trust auth). The table structure is documented in
[`backend/schema.sql`](backend/schema.sql).

On start the server creates the tables (`readings`, `nft_mints`) automatically and serves
the frontend from `../frontend`. Open:

- Dashboard:    `http://localhost:3000/`
- Marketplace:  `http://localhost:3000/market.html`

Useful endpoints: `GET /readings`, `GET /nfts`, `GET /last-total`, `POST /upload`,
`POST /mint/start`, `GET /mint/status`.

---

## 2. Contracts — deploy

```bash
cd contracts
cp .env.example .env          # fill in PRIVATE_KEY (deployer needs Base Sepolia test ETH)
forge install                 # pulls OpenZeppelin / forge-std
forge build

# deploy to Base Sepolia
forge script script/Deploy.s.sol \
  --rpc-url "$BASE_SEPOLIA_RPC_URL" \
  --broadcast
```

- **GreenEnergyCredit** is an ERC-1155 credit. Its `mint()` calls
  `verifyProofAggregation(...)` on the zkVerify verifier — it only mints if the proof was
  really aggregated under `domainId 2`. It also prevents replay (`usedAgg`) and keeps the
  per-device cumulative cursor (`lastTo`).
- **GreenEnergyMarketplace** is a simple escrow market: `list` / `buy` (partial buys) /
  `cancel`, settled in ETH.

If you redeploy, update the addresses in `frontend/index.html` and `frontend/market.html`,
and in `backend/server.js` (`CREDIT`).

---

## 3. Arduino (ESP32) — how it writes the data

The firmware is `firmware/solar_modbus_signed_en.ino`. **This is the real acquisition
firmware** — nothing is hardcoded; the kWh value comes straight from the inverter's
**total-energy register `0x310D`** over Modbus.

What it does each loop (once per hour):
1. Send one Modbus request (device `0x01`, function code `0x04`, CRC16-MODBUS), reading 18
   registers from `0x3100` — PV voltage/current/power, today's kWh, and total kWh.
2. Build the message `SHA256( device_num(8 bytes BE) + total_kWh(4 bytes BE) )`.
   *(This exact layout is shared by the backend verifier and the Noir circuit.)*
3. The **ATECC608** signs that hash with its P-256 private key (the key never leaves the chip).
4. `POST` the reading + signature to `/upload`.

**Wiring**
- Inverter RS485 → MAX485 module; MAX485 `RO → ESP32 GPIO18`, `DI → GPIO17`.
- ATECC608 over I²C: `SDA → GPIO8`, `SCL → GPIO9`, `VCC → 3V3`, `GND → GND` (address `0x60`).

**Before flashing, edit the top of the `.ino`:**
- `WIFI_SSID` / `WIFI_PASS` — your 2.4 GHz WiFi.
- `SERVER_URL` — your machine's LAN IP, e.g. `http://192.168.x.x:3000/upload`.

**Flash it** (Arduino IDE):
- `Tools → Board` → your ESP32 model.
- `Tools → Port` → the ESP32's serial port.
- `Tools → USB CDC On Boot → Enabled` (otherwise the Serial Monitor is blank).
- Compile + Upload, then open the Serial Monitor (115200). You should see
  `POST -> HTTP 200  total=… signature=OK`. The Dashboard updates in real time.

> Note: the chip is one-time locked. If `signature=(empty)` appears, the ATECC608 is not
> wired/locked, and the reading cannot be proven later. Check the I²C wiring.

---

## 4. NFT — minting flow (Dashboard → zkVerify → Base)

On the Dashboard, click **Mint**. Behind the scenes:

1. Frontend calls `POST /mint/start`. The backend computes the range to mint:
   `from = on-chain lastTo`, `to = latest total kWh in the DB`.
2. The backend spawns `prove_and_submit.js`, which:
   - runs `gen_prover.js` → pulls the **two real signed readings** (at `total = from` and
     `total = to`) from Postgres and writes `noir/Prover.toml`;
   - runs `nargo execute`, then `bb prove` and `bb write_vk` (UltraHonk, `--oracle_hash keccak`);
   - submits to **Kurier** (see §5) and polls until `Aggregated`, returning
     `aggregationId / leaf / merklePath / leafCount / index`.
3. The frontend polls `GET /mint/status`. Once aggregated, MetaMask pops up and the user
   calls `GreenEnergyCredit.mint(...)`, which internally calls
   `verifyProofAggregation(...)` on `0x0807…1e8A8`. The NFT is minted only if it passes.
4. `POST /mint/record` saves the real tx hash; it shows up in the Dashboard's Mint History
   with a link to the Base explorer.

The circuit (`noir/src/main.nr`) verifies both P-256 signatures **inside** the circuit
(`std::ecdsa_secp256r1`, the same algorithm the ATECC608 uses) and folds the public key +
hashes into a single **Poseidon2** commitment, so there is only 1 public input (≤ 32 limit).

---

## 5. Kurier — how the verification is submitted

We use **Kurier** (the zkVerify REST relayer) so the backend needs **no Substrate wallet** —
just an API key. `prove_and_submit.js` does:

1. `POST {KURIER_API_BASE_URL}/register-vk/{API_KEY}` with `proofType: ultrahonk`,
   `proofOptions: { version: V0_84, variant: Plain }`, and the `vk` → returns `vkHash`.
2. `POST {KURIER_API_BASE_URL}/submit-proof/{API_KEY}` with `domainId: 2` and
   `proofData { proof, publicSignals, vk: vkHash }` → returns a `jobId`.
3. Poll `GET {KURIER_API_BASE_URL}/job-status/{API_KEY}/{jobId}` every 15 s until
   `status === 'Aggregated'`, then read `aggregationDetails`
   (`leaf`, `merkleProof`, `numberOfLeaves`, `leafIndex`).

Those values are exactly the parameters the contract's `verifyProofAggregation` needs.

> **Keep the Kurier API key in `backend/.env` only.** The frontend must always go through
> your own backend, never call Kurier directly.

---

## 6. Marketplace — using the NFT

Open `market.html`, connect your wallet (Base Sepolia):
- **List**: pick a tokenId and amount, set a price in ETH, and list it for sale.
- **Buy**: another wallet buys all or part of a listing; the NFT transfers and ETH settles.
- **Cancel**: the seller can pull a listing.

Each green-energy credit (ERC-1155) corresponds to verified clean-power generation; a buyer
can later **retire** it to offset carbon emissions.

---

## 7. Knowledge base — how to use it

The `knowledgebase/` folder is a set of structured **YAML docs** that describe how zkVerify,
Kurier, proof aggregation, the contract verification, the env layout, version pinning, and the
security boundaries actually work. They are written to be **fed to an AI coding assistant**
(Claude, Cursor, etc.) so it can build the frontend / wire up the integration for you — instead
of you reading everything by hand.

Start from these entry points:
- `knowledgebase/INDEX.yaml` — the map of every doc and what it covers.
- `knowledgebase/README.md` — how the knowledge base is organized.
- `knowledgebase/handbook/` — copy-paste-able worked examples (aggregation via Kurier, direct, non-aggregation).

**How to use it with an AI assistant:**
1. Point the assistant at the whole `knowledgebase/` folder (drag it in, or add it to the
   workspace/context).
2. Ask in plain language, e.g. *"Using this knowledge base, build a dashboard that reads my
   readings from the backend and adds a Mint button that integrates zkVerify via Kurier with
   domainId 2."*
3. The assistant reads `kurier.api.yaml`, `proof.aggregation.yaml`, `base.contract.verification.yaml`,
   `env.schema.yaml`, etc. and generates code that already matches this project's conventions.

Key files worth knowing:
- `kurier.api.yaml`, `kurier.status.yaml` — the Kurier REST flow (register-vk → submit-proof → poll).
- `proof.aggregation.yaml`, `proof.statement.yaml` — how proofs are aggregated and what we prove.
- `base.contract.verification.yaml` — `verifyProofAggregation` parameters on Base.
- `version.alignment.yaml` — exact `nargo` / `bb` / proof-option versions that must match.
- `security.boundaries.yaml` — what must stay server-side (e.g. the Kurier API key).

---

## Final result — live demo

The marketplace frontend was generated with **Remix QuickDapp** and deployed to **IPFS + ENS**.
This is the final, publicly reachable result:

### 👉 https://marketplacetest.remixdapp.eth.limo/

Connect a Base Sepolia wallet to view listings, list a green-energy NFT, and buy one.
