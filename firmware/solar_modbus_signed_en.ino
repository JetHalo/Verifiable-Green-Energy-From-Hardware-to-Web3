// ===== Read inverter over Modbus -> ATECC608 sign -> POST to server =====
// Real acquisition: nothing is hardcoded. The kWh comes straight from the
// inverter's Total-energy register (0x310D) over RS485 / Modbus.
//
// Signed message = SHA256( device_num(8 bytes BE) + total_kWh(4 bytes BE) ),
// identical to server/verifySig, gen_prover.js and the Noir circuit, so the
// signature verifies on the server and can be proven in ZK.
//
// Library needed: Arduino IDE -> Library Manager -> "SparkFun ATECCX08a".
// Wiring: RS485 module to inverter A/B; MAX485 RO->GPIO18, DI->GPIO17.
//         ATECC608 SDA->GPIO8, SCL->GPIO9, VCC->3V3, GND->GND (I2C addr 0x60).

#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <SparkFun_ATECCX08a_Arduino_Library.h>
#include "mbedtls/sha256.h"

const char* WIFI_SSID   = "YOUR_WIFI_SSID";          // <- your 2.4 GHz WiFi name
const char* WIFI_PASS   = "YOUR_WIFI_PASSWORD";      // <- your WiFi password
const char* SERVER_URL  = "http://YOUR_SERVER_IP:3000/upload";  // <- LAN IP of the machine running the backend

const char*    DEVICE_ID  = "SP1216-01";
const uint64_t DEVICE_NUM = 1216;

#define RS485_RX 18          // MAX485 RO -> ESP32 RX
#define RS485_TX 17          // MAX485 DI -> ESP32 TX
#define INVERTER_ADDR 0x01   // Modbus slave address
#define I2C_SDA 8
#define I2C_SCL 9

HardwareSerial RS485(1);
ATECCX08A atecc;
bool canSign = false;        // chip locked -> can sign

// ---------- Modbus (function code 0x04, CRC16-MODBUS) ----------
uint16_t crc16(uint8_t* buf, int len) {
  uint16_t crc = 0xFFFF;
  for (int i = 0; i < len; i++) {
    crc ^= buf[i];
    for (int j = 0; j < 8; j++) {
      if (crc & 0x0001) { crc >>= 1; crc ^= 0xA001; } else crc >>= 1;
    }
  }
  return crc;
}

bool readRegs(uint16_t start, uint16_t count, uint16_t* out) {
  uint8_t req[8];
  req[0] = INVERTER_ADDR; req[1] = 0x04;
  req[2] = start >> 8; req[3] = start & 0xFF;
  req[4] = count >> 8; req[5] = count & 0xFF;
  uint16_t crc = crc16(req, 6); req[6] = crc & 0xFF; req[7] = crc >> 8;
  while (RS485.available()) RS485.read();
  RS485.write(req, 8); RS485.flush();
  int expect = 5 + count * 2; uint8_t resp[260]; int got = 0; unsigned long t0 = millis();
  while (got < expect && millis() - t0 < 1000) if (RS485.available()) resp[got++] = RS485.read();
  if (got < expect) return false;
  if (resp[0] != INVERTER_ADDR || resp[1] != 0x04) return false;
  uint16_t rc = crc16(resp, expect - 2);
  if ((rc & 0xFF) != resp[expect-2] || (rc >> 8) != resp[expect-1]) return false;
  for (int i = 0; i < count; i++) out[i] = (resp[3+i*2] << 8) | resp[3+i*2+1];
  return true;
}

// ---------- helpers ----------
void connectWiFi() {
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting WiFi");
  while (WiFi.status() != WL_CONNECTED) { delay(500); Serial.print("."); }
  Serial.print(" connected, IP="); Serial.println(WiFi.localIP());
}
String toHex(uint8_t* buf, int len) {
  String s = "";
  for (int i = 0; i < len; i++) { if (buf[i] < 16) s += "0"; s += String(buf[i], HEX); }
  return s;
}

// ---------- setup ----------
void setup() {
  Serial.begin(115200);
  delay(1000);
  RS485.begin(9600, SERIAL_8N1, RS485_RX, RS485_TX);   // 9600 8N1
  Wire.begin(I2C_SDA, I2C_SCL);

  if (!atecc.begin()) {
    Serial.println("ATECC608 not found (check wiring / address 0x60)");
  } else {
    atecc.readConfigZone(false);
    Serial.print("Chip serial: "); Serial.println(toHex(atecc.serialNumber, 9));
    if (atecc.configLockStatus && atecc.dataOTPLockStatus) {
      canSign = true;
      Serial.println("ATECC608 locked, ready to sign");
    } else {
      Serial.println("WARNING: ATECC608 not locked, signature will be empty");
    }
  }
  connectWiFi();
}

// ---------- loop: read -> sign -> post ----------
void loop() {
  if (WiFi.status() != WL_CONNECTED) connectWiFi();

  // Read 18 registers starting at 0x3100 (one Modbus 0x04 request)
  uint16_t r[18];
  if (!readRegs(0x3100, 18, r)) {
    Serial.println("Modbus read failed (check RS485 wiring / inverter power)");
    delay(2000);
    return;
  }

  float    pvVoltage = r[3]  * 0.1f;   // 0x3103 PV voltage  x0.1 V
  float    pvCurrent = r[4]  * 0.1f;   // 0x3104 PV current  x0.1 A
  int      pvPower   = r[5];           // 0x3105 PV power     W
  float    dayKWh    = r[12] * 0.1f;   // 0x310C today        x0.1 kWh
  uint32_t totalKWh  = r[13];          // 0x310D total energy x1 kWh  <- NFT counts this

  // -- Sign: message = SHA256( DEVICE_NUM(8 BE) + totalKWh(4 BE) ) --
  uint8_t msg[12];
  for (int i = 0; i < 8; i++) msg[7 - i]  = (DEVICE_NUM >> (8 * i)) & 0xFF;
  for (int i = 0; i < 4; i++) msg[11 - i] = (totalKWh   >> (8 * i)) & 0xFF;
  uint8_t hash[32];
  mbedtls_sha256(msg, 12, hash, 0);
  String sigHex = "";
  if (canSign) { atecc.createSignature(hash); sigHex = toHex(atecc.signature, 64); }

  // Build JSON and POST to the server
  String json = "{";
  json += "\"deviceId\":\""  + String(DEVICE_ID) + "\",";
  json += "\"deviceNum\":"   + String((unsigned long)DEVICE_NUM) + ",";
  json += "\"pvVoltage\":"   + String(pvVoltage, 1) + ",";
  json += "\"pvCurrent\":"   + String(pvCurrent, 1) + ",";
  json += "\"pvPower\":"     + String(pvPower) + ",";
  json += "\"dayKWh\":"      + String(dayKWh, 1) + ",";
  json += "\"totalKWh\":"    + String(totalKWh) + ",";
  json += "\"signature\":\"" + sigHex + "\"";
  json += "}";

  HTTPClient http;
  http.begin(SERVER_URL);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(json);
  Serial.printf("POST -> HTTP %d  total=%u kWh  signature=%s\n",
                code, totalKWh, canSign ? "OK" : "(empty, chip not locked)");
  http.end();

  delay(3600000UL);   // read once per hour (3,600,000 ms). For a quick demo you can lower this.
}
